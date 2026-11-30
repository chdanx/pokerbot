import os

from sqlalchemy import create_engine, Column, Integer, String, Date, DateTime, Float, Boolean, ForeignKey, LargeBinary, Table, event, func, inspect, text, UniqueConstraint, Index
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import deferred, sessionmaker, relationship
from datetime import date, datetime
import matplotlib.pyplot as plt
import io

Base = declarative_base()

# Таблица для связи между играми и участниками
game_players_association = Table(
    'game_players_association',
    Base.metadata,
    Column('game_id', Integer, ForeignKey('poker_games.id')),
    Column('player_id', Integer, ForeignKey('players.id'))
)

class Player(Base):
    __tablename__ = 'players'

    id = Column(Integer, primary_key=True)
    room_id = Column(Integer, ForeignKey('rooms.id'), nullable=False, index=True)
    name = Column(String, nullable=False)

    __table_args__ = (UniqueConstraint('room_id', 'name', name='uq_players_room_name'),)


class City(Base):
    __tablename__ = 'cities'

    id = Column(Integer, primary_key=True)
    room_id = Column(Integer, ForeignKey('rooms.id'), nullable=False, index=True)
    name = Column(String, nullable=False)

    __table_args__ = (UniqueConstraint('room_id', 'name', name='uq_cities_room_name'),)


class Room(Base):
    __tablename__ = 'rooms'

    id = Column(Integer, primary_key=True)
    name = Column(String(120), nullable=False)
    code_hash = Column(String(64), nullable=False, unique=True)
    created_by_telegram_id = Column(String(32), nullable=False)


class RoomMember(Base):
    __tablename__ = 'room_members'

    room_id = Column(Integer, ForeignKey('rooms.id'), primary_key=True)
    telegram_id = Column(String(32), primary_key=True)
    role = Column(String(16), nullable=False, default='member')
    player_id = Column(Integer, ForeignKey('players.id'), nullable=True)

    room = relationship('Room', backref='members')
    player = relationship('Player')
    __table_args__ = (Index('uq_room_members_player_id', 'player_id', unique=True),)


class TelegramProfile(Base):
    __tablename__ = 'telegram_profiles'

    telegram_id = Column(String(32), primary_key=True)
    name = Column(String(130), nullable=False)
    username = Column(String(64))
    auth_date = Column(Integer, nullable=False)
    last_room_id = Column(Integer, ForeignKey('rooms.id'))
    avatar_data = deferred(Column(LargeBinary))
    avatar_version = Column(String(64))
    avatar_checked_at = Column(Integer)


class PlayerLinkRequest(Base):
    __tablename__ = 'player_link_requests'

    id = Column(Integer, primary_key=True)
    room_id = Column(Integer, ForeignKey('rooms.id'), nullable=False, index=True)
    telegram_id = Column(String(32), ForeignKey('telegram_profiles.telegram_id'), nullable=False)
    player_id = Column(Integer, ForeignKey('players.id'))
    new_name = Column(String(120))
    status = Column(String(16), nullable=False, default='pending')

    player = relationship('Player')
    profile = relationship('TelegramProfile')
    __table_args__ = (Index('uq_pending_player_link_request', 'room_id', 'telegram_id', unique=True,
                            sqlite_where=text("status = 'pending'")),)

class PokerGame(Base):
    __tablename__ = 'poker_games'

    id = Column(Integer, primary_key=True)
    room_id = Column(Integer, ForeignKey('rooms.id'), nullable=False, index=True)
    date = Column(Date, default=date.today())
    city = Column(String)
    players_count = Column(Integer)
    winner = Column(String)
    second_place = Column(String)
    third_place = Column(String, nullable=True)
    winner_player_id = Column(Integer, ForeignKey('players.id'))
    second_place_player_id = Column(Integer, ForeignKey('players.id'))
    third_place_player_id = Column(Integer, ForeignKey('players.id'))
    rebuys = Column(Integer)
    bank = Column(Float)
    buyin = Column(Float)
    big_blind = Column(Float)
    was_hookah = Column(Boolean, nullable=False, default=False)
    beer_liters = Column(Float, nullable=False, default=0)
    description = Column(String, nullable=True)
    # Архивные записи содержат результат, но не подтверждённый состав игроков.
    # Они не должны попадать в личную и общую статистику.
    is_archive = Column(Boolean, nullable=False, default=False)
    archive_source = Column(String(255), nullable=True)
    # This is deliberately independent from the played-on date: it lets the UI
    # distinguish a genuinely new result from an older game entered later.
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)

    # Связь с участниками
    players = relationship("Player", secondary=game_players_association, backref="poker_games")
    player_rebuys = relationship("GamePlayerRebuy", cascade="all, delete-orphan", back_populates="game")


class GamePlayerRebuy(Base):
    """Individual rebuy counts; absent rows mean that old games lack detail."""
    __tablename__ = 'game_player_rebuys'

    game_id = Column(Integer, ForeignKey('poker_games.id'), primary_key=True)
    player_id = Column(Integer, ForeignKey('players.id'), primary_key=True)
    count = Column(Integer, nullable=False, default=0)

    game = relationship("PokerGame", back_populates="player_rebuys")
    player = relationship("Player")


class SeasonMetadata(Base):
    __tablename__ = 'season_metadata'

    room_id = Column(Integer, ForeignKey('rooms.id'), primary_key=True)
    start = Column(Date, primary_key=True)
    title = Column(String(120), nullable=True)
    image_data = Column(LargeBinary, nullable=True)
    image_mime = Column(String(40), nullable=True)

PODIUM_FIELDS = ('winner', 'second_place', 'third_place')


def migrate_player_links(connection):
    member_columns = {column['name'] for column in inspect(connection).get_columns('room_members')}
    if 'player_id' not in member_columns:
        connection.exec_driver_sql('ALTER TABLE room_members ADD COLUMN player_id INTEGER REFERENCES players(id)')
    connection.exec_driver_sql('CREATE UNIQUE INDEX IF NOT EXISTS uq_room_members_player_id ON room_members(player_id)')
    game_columns = {column['name'] for column in inspect(connection).get_columns('poker_games')}
    for field in PODIUM_FIELDS:
        column = f'{field}_player_id'
        if column in game_columns:
            continue
        connection.exec_driver_sql(f'ALTER TABLE poker_games ADD COLUMN {column} INTEGER REFERENCES players(id)')
        connection.exec_driver_sql(f"""
            UPDATE poker_games SET {column} = (
                SELECT CASE WHEN COUNT(*) = 1 THEN MIN(players.id) END
                FROM players
                WHERE players.room_id = poker_games.room_id
                  AND unicode_casefold(players.name) = unicode_casefold(poker_games.{field})
                  AND (poker_games.is_archive OR EXISTS (
                      SELECT 1 FROM game_players_association
                      WHERE game_id = poker_games.id AND player_id = players.id
                  ))
            ) WHERE {field} IS NOT NULL
        """)


def archive_player_id(session, room_id, name):
    if not name:
        return None
    matches = session.query(Player.id).filter(
        Player.room_id == room_id, func.unicode_casefold(Player.name) == name.casefold(),
    ).limit(2).all()
    return matches[0][0] if len(matches) == 1 else None


def init_db():
    database_url = os.getenv('DATABASE_URL', 'sqlite:///data/poker_games.db')
    engine = create_engine(database_url)
    if engine.dialect.name != 'sqlite':
        Base.metadata.create_all(engine)
        return engine

    @event.listens_for(engine, 'connect')
    def register_search_functions(connection, _):
        connection.create_function('unicode_casefold', 1, lambda value: value.casefold() if value is not None else None)

    with engine.begin() as connection:
        # The bot and API start together against the same SQLite file.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        schema = inspect(connection)
        if schema.has_table('poker_games'):
            columns = {column['name'] for column in schema.get_columns('poker_games')}
            if 'room_id' not in columns:
                raise RuntimeError('Legacy database detected. Run migrate_rooms.py before starting the application.')
        Base.metadata.create_all(connection)
        columns = {column['name'] for column in inspect(connection).get_columns('poker_games')}
        additions = {
            'was_hookah': 'BOOLEAN NOT NULL DEFAULT 0',
            'beer_liters': 'FLOAT NOT NULL DEFAULT 0',
            'is_archive': 'BOOLEAN NOT NULL DEFAULT 0',
            'archive_source': 'VARCHAR(255)',
            'created_at': 'DATETIME',
            'third_place': 'VARCHAR',
        }
        for name, definition in additions.items():
            if name not in columns:
                connection.exec_driver_sql(f'ALTER TABLE poker_games ADD COLUMN {name} {definition}')
        if 'created_at' not in columns:
            connection.exec_driver_sql("UPDATE poker_games SET created_at = date || ' 00:00:00' WHERE created_at IS NULL")
        migrate_player_links(connection)
    return engine


def get_session(engine):
    Session = sessionmaker(bind=engine)
    return Session()

def generate_pie_chart_stats():
    session = get_session(init_db())
    
    stats = session.query(
        PokerGame.winner,
        func.sum(PokerGame.bank).label('total_bank')
    ).group_by(PokerGame.winner).all()
    
    if not stats:
        return None
    
    players = [stat.winner for stat in stats]
    banks = [float(stat.total_bank) for stat in stats]
    total = sum(banks)
    percentages = [bank/total*100 for bank in banks]
    
    plt.figure(figsize=(10, 8))
    
    explode = [0.1 if bank == max(banks) else 0 for bank in banks]
    
    # Красивые цвета
    colors = plt.cm.Pastel1(range(len(players)))
    
    wedges, texts, autotexts = plt.pie(
        banks,
        labels=players,
        autopct=lambda p: f'{p:.1f}%',
        startangle=140,
        colors=colors,
        explode=explode,
        shadow=True,
        textprops={'fontsize': 12}
    )
    
    for autotext in autotexts:
        autotext.set_color('black')
        autotext.set_fontsize(12)
    
    plt.title('Распределение выигранных банков между игроками', pad=20)
    
    legend_labels = [f'{p} - {b:.2f}' for p, b in zip(players, banks)]
    plt.legend(
        wedges,
        legend_labels,
        title="Игроки и их выигрыш за все время",
        loc="center left",
        bbox_to_anchor=(1, 0, 0.5, 1),
        fontsize=10
    )
    plt.setp(autotexts, size=12, weight="bold")  

    centre_circle = plt.Circle((0,0), 0.50, fc='white')
    fig = plt.gcf()
    fig.gca().add_artist(centre_circle)
    plt.text(0, 0, f"Всего разыграно:\n{total:.2f}", ha='center', va='center', fontsize=15)
    
    plt.tight_layout()
    
    buf = io.BytesIO()
    plt.savefig(buf, format='png', dpi=100, bbox_inches='tight')
    buf.seek(0)
    plt.close()
    
    return buf
