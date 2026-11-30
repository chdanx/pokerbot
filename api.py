"""HTTP API for the Telegram Mini App."""
import hashlib
import hmac
import json
import os
import time
import base64
import secrets
from datetime import date, datetime, timedelta
from functools import lru_cache
from urllib.parse import parse_qsl, quote
from urllib.request import urlopen

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload

from database import (
    PODIUM_FIELDS, City, GamePlayerRebuy, Player, PlayerLinkRequest, PokerGame,
    Room, RoomMember, SeasonMetadata, TelegramProfile, archive_player_id, get_session, init_db,
)

FIRST_SEASON_START = date(2025, 1, 1)
FIRST_SEASON_END = date(2025, 5, 31)
FIFTH_SEASON_START = date(2026, 12, 1)
MIN_RANKED_PLAYERS = 4
MIN_RANKED_GAMES = 7
PODIUM_POINTS = (100, 35, 0)

app = FastAPI(title="Poker Stats API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin for origin in os.getenv("CORS_ORIGINS", "").split(",") if origin],
    allow_methods=["*"], allow_headers=["*"],
)


@lru_cache(maxsize=1)
def api_engine():
    return init_db()


def db_session():
    session = get_session(api_engine())
    try:
        yield session
    finally:
        session.close()


def telegram_user(x_telegram_init_data: str = Header(...)) -> dict:
    """Verify initData before trusting the Telegram user contained in it."""
    token = os.getenv("TELEGRAM_BOT_TOKEN")
    if not token:
        raise HTTPException(500, "TELEGRAM_BOT_TOKEN is not configured")
    values = dict(parse_qsl(x_telegram_init_data, keep_blank_values=True))
    received_hash = values.pop("hash", None)
    try:
        auth_date = int(values.get("auth_date", "0"))
    except ValueError as error:
        raise HTTPException(401, "Invalid Telegram session") from error
    if not received_hash or not auth_date or abs(time.time() - auth_date) > 86_400:
        raise HTTPException(401, "Telegram session has expired")
    check_string = "\n".join(f"{key}={value}" for key, value in sorted(values.items()))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    expected_hash = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_hash, received_hash):
        raise HTTPException(401, "Invalid Telegram session")
    try:
        user = json.loads(values["user"])
        if not isinstance(user, dict):
            raise ValueError
        return {**user, "auth_date": auth_date}
    except (KeyError, ValueError) as error:
        raise HTTPException(401, "Telegram user is missing") from error


def telegram_id(user: dict) -> str:
    user_id = user.get("id")
    if type(user_id) is not int or user_id < 1:
        raise HTTPException(401, "Telegram user id is missing")
    return str(user_id)


def room_access(
    x_room_id: int = Header(...), user: dict = Depends(telegram_user), session: Session = Depends(db_session),
) -> tuple[Room, RoomMember]:
    """Resolve the selected room only if the verified Telegram user belongs to it."""
    member = session.get(RoomMember, {"room_id": x_room_id, "telegram_id": telegram_id(user)})
    if not member:
        raise HTTPException(403, "Нет доступа к этой комнате")
    room = session.get(Room, x_room_id)
    if not room:
        raise HTTPException(404, "Комната не найдена")
    return room, member


def require_owner(access):
    if access[1].role != "owner":
        raise HTTPException(403, "Действие доступно владельцу комнаты")


def sync_profile(session: Session, user: dict) -> TelegramProfile:
    user_id = telegram_id(user)
    auth_date = user["auth_date"]
    profile = session.get(TelegramProfile, user_id)
    if profile is not None and profile.auth_date >= auth_date:
        return profile
    name = " ".join(str(user.get(field) or "").strip() for field in ("first_name", "last_name")).strip()
    values = {"name": name or "Пользователь Telegram", "username": user.get("username") or None, "auth_date": auth_date}
    query = insert(TelegramProfile).values(telegram_id=user_id, **values)
    session.execute(query.on_conflict_do_update(
        index_elements=[TelegramProfile.telegram_id], set_=values, where=TelegramProfile.auth_date < auth_date,
    ))
    session.commit()
    return session.get(TelegramProfile, user_id)


def telegram_json(url: str) -> dict:
    with urlopen(url, timeout=4) as response:
        result = json.load(response)
    if not result.get("ok"):
        raise ValueError("Telegram API request failed")
    return result["result"]


def refresh_avatar(user_id: str):
    if os.getenv("TELEGRAM_AVATAR_SYNC", "1") != "1":
        return
    with get_session(api_engine()) as session:
        now = int(time.time())
        updated = session.query(TelegramProfile).filter(
            TelegramProfile.telegram_id == user_id,
            or_(TelegramProfile.avatar_checked_at.is_(None), TelegramProfile.avatar_checked_at < now - 900),
        ).update({TelegramProfile.avatar_checked_at: now})
        session.commit()
        if not updated:
            return
        token = os.environ["TELEGRAM_BOT_TOKEN"]
        api_url = f"https://api.telegram.org/bot{token}"
        try:
            photos = telegram_json(f"{api_url}/getUserProfilePhotos?user_id={user_id}&limit=1")["photos"]
            data = None
            if photos:
                photo = next((size for size in photos[0] if size["width"] >= 120), photos[0][-1])
                file = telegram_json(f"{api_url}/getFile?file_id={quote(photo['file_id'], safe='')}")
                with urlopen(f"https://api.telegram.org/file/bot{token}/{quote(file['file_path'])}", timeout=4) as response:
                    data = response.read(256 * 1024 + 1)
                if len(data) > 256 * 1024 or not data.startswith(b"\xff\xd8\xff"):
                    return
        except (OSError, ValueError, KeyError, IndexError):
            return
        profile = session.get(TelegramProfile, user_id)
        if profile.avatar_data != data:
            profile.avatar_data = data
            profile.avatar_version = secrets.token_urlsafe(18) if data else None
            session.commit()


def public_profile(profile: TelegramProfile | None) -> dict | None:
    if profile is None:
        return None
    return {
        "name": profile.name, "username": profile.username,
        "avatar_url": f"/api/profiles/{profile.avatar_version}/avatar" if profile.avatar_version else None,
    }


def room_players(session: Session, room_id: int) -> list[dict]:
    rows = session.query(Player, TelegramProfile, RoomMember.player_id).outerjoin(
        RoomMember, (RoomMember.player_id == Player.id) & (RoomMember.room_id == Player.room_id),
    ).outerjoin(TelegramProfile, TelegramProfile.telegram_id == RoomMember.telegram_id).filter(
        Player.room_id == room_id,
    ).order_by(Player.name).all()
    return [{"id": player.id, "name": player.name, "linked": linked is not None, "telegram": public_profile(profile)}
            for player, profile, linked in rows]


def link_request_dict(item: PlayerLinkRequest) -> dict:
    return {"id": item.id, "status": item.status, "player_id": item.player_id,
            "name": item.player.name if item.player else item.new_name, "telegram": public_profile(item.profile)}


class PlayerLinkPayload(BaseModel):
    player_id: int | None = Field(default=None, gt=0)
    new_name: str | None = Field(default=None, max_length=120)


class ArchivePlayerPayload(BaseModel):
    player_id: int | None = Field(gt=0)


class LastRoomPayload(BaseModel):
    room_id: int = Field(gt=0)


class GamePayload(BaseModel):
    date: date
    city: str = Field(min_length=1, max_length=120)
    players_count: int = Field(ge=2)
    winner: str = Field(min_length=1, max_length=120)
    second_place: str = Field(min_length=1, max_length=120)
    third_place: str | None = Field(default=None, min_length=1, max_length=120)
    participants: list[str] = Field(default_factory=list)
    rebuys: int = Field(ge=0, le=100)
    player_rebuys: dict[str, int] = Field(default_factory=dict)
    buyin: float = Field(gt=0)
    big_blind: float = Field(gt=0)
    was_hookah: bool = False
    beer_liters: float = Field(default=0, ge=0, le=100)
    description: str | None = Field(default=None, max_length=2000)
    is_archive: bool = False

    @field_validator("city")
    @classmethod
    def clean_city(cls, city: str) -> str:
        city = city.strip()
        if not city:
            raise ValueError("City must not be empty")
        return city

    @field_validator("third_place", mode="before")
    @classmethod
    def clean_third_place(cls, name: str | None) -> str | None:
        return (name.strip() or None) if isinstance(name, str) else name

    @field_validator("participants")
    @classmethod
    def unique_participants(cls, players: list[str]) -> list[str]:
        cleaned = [player.strip() for player in players if player.strip()]
        if len(cleaned) != len(set(cleaned)):
            raise ValueError("Participants must be unique")
        return cleaned

    @field_validator("player_rebuys")
    @classmethod
    def valid_rebuy_counts(cls, values: dict[str, int]) -> dict[str, int]:
        cleaned = {name.strip(): count for name, count in values.items() if name.strip() and count > 0}
        if any(count > 100 for count in cleaned.values()):
            raise ValueError("Individual rebuy count must not exceed 100")
        return cleaned

    @field_validator("beer_liters")
    @classmethod
    def half_liter_steps(cls, liters: float) -> float:
        if abs(liters * 2 - round(liters * 2)) > 1e-9:
            raise ValueError("Beer volume must use 0.5 liter steps")
        return liters


class PlayerPayload(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def clean_name(cls, name: str) -> str:
        name = name.strip()
        if not name:
            raise ValueError("Player name must not be empty")
        return name


class RoomPayload(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def clean_name(cls, name: str) -> str:
        name = name.strip()
        if not name:
            raise ValueError("Название комнаты не должно быть пустым")
        return name


class JoinRoomPayload(BaseModel):
    code: str = Field(min_length=12, max_length=100)

    @field_validator("code")
    @classmethod
    def clean_code(cls, code: str) -> str:
        return code.strip().upper()


class SeasonMetadataPayload(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    image: str | None = Field(default=None, max_length=2_800_000)
    remove_image: bool = False

    @field_validator("title")
    @classmethod
    def clean_title(cls, title: str | None) -> str | None:
        return title.strip() if title and title.strip() else None


def game_payouts(game: PokerGame) -> tuple[float | None, float | None]:
    """Split the recorded pot using the room's payout rule."""
    if game.rebuys is None or game.rebuys < 0 or game.bank is None or game.bank < 0:
        return None, None
    bank = round(game.bank, 2)
    if game.rebuys == 0:
        return bank, 0
    if game.buyin is None or not 0 < game.buyin <= bank:
        return None, None
    second = round(game.buyin, 2)
    return round(bank - second, 2), second


def winning_payout_order(game: PokerGame) -> tuple[float, date, int]:
    amount, _ = game_payouts(game)
    return amount if amount is not None else -1, game.date, game.id


def archive_names(session: Session, room_id: int) -> dict[str, int | None]:
    matches = {}
    for player_id, name in session.query(Player.id, Player.name).filter_by(room_id=room_id):
        key = name.strip().casefold()
        matches[key] = None if key in matches else player_id
    return matches


def game_podium_ids(game: PokerGame, names: dict[str, int | None]) -> dict[str, int | None]:
    ids = {field: getattr(game, f"{field}_player_id") for field in PODIUM_FIELDS}
    for field in PODIUM_FIELDS:
        name = getattr(game, field)
        if game.is_archive and name and ids[field] is None:
            player_id = names.get(name.strip().casefold())
            if player_id is not None and player_id not in ids.values():
                ids[field] = player_id
    return ids


def archive_place_needs_review(name: str, player_id: int | None, names: dict[str, int | None]) -> bool:
    return player_id is None or names.get(name.strip().casefold()) != player_id


def game_dict(game: PokerGame, detailed: bool = False, *, names: dict[str, int | None] | None = None) -> dict:
    winner_payout, second_place_payout = game_payouts(game)
    result = {
        "id": game.id, "date": game.date.isoformat(), "city": game.city,
        "players_count": game.players_count, "winner": game.winner,
        "second_place": game.second_place, "third_place": game.third_place, "bank": round(game.bank, 2),
        "winner_payout": winner_payout, "second_place_payout": second_place_payout,
        "created_at": game.created_at.isoformat() if game.created_at else None,
        "rebuys": game.rebuys, "buyin": game.buyin, "big_blind": game.big_blind,
        "was_hookah": game.was_hookah,
        "beer_liters": game.beer_liters,
        "description": game.description,
        "is_archive": game.is_archive,
    }
    if detailed:
        names = names or {}
        result["participants"] = sorted(player.name for player in game.players)
        result["participant_ids"] = {player.name: player.id for player in game.players}
        result["podium_player_ids"] = game_podium_ids(game, names)
        result["archive_review_available"] = game.is_archive and any(
            archive_place_needs_review(name, result["podium_player_ids"][field], names)
            for field in PODIUM_FIELDS if (name := getattr(game, field))
        )
        result["player_rebuys"] = {item.player.name: item.count for item in game.player_rebuys if item.count}
    return result


def game_details_dict(game: PokerGame, session: Session) -> dict:
    names = archive_names(session, game.room_id) if game.is_archive else None
    return game_dict(game, detailed=True, names=names)


def room_dict(room: Room, member: RoomMember) -> dict:
    return {"id": room.id, "name": room.name, "role": member.role}


def room_code() -> str:
    # 128 bits of entropy: the invitation is a secret, not an identifier.
    return f"POKER-{secrets.token_urlsafe(16).upper()}"


def code_hash(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def game_averages(games: list[PokerGame]) -> dict:
    """Metrics that remain meaningful even when the game list is empty."""
    count = len(games)
    if not count:
        return {"games": 0, "bank": 0, "avg_bank": 0, "avg_players": 0, "avg_rebuys": 0, "hookah_sessions": 0, "beer_liters": 0}
    return {
        "games": count,
        "bank": round(sum(game.bank for game in games), 2),
        "avg_bank": round(sum(game.bank for game in games) / count, 2),
        "avg_players": round(sum(game.players_count for game in games) / count, 1),
        "avg_rebuys": round(sum((game.rebuys or 0) for game in games) / count, 1),
        "hookah_sessions": sum(bool(game.was_hookah) for game in games),
        "beer_liters": round(sum(game.beer_liters or 0 for game in games), 1),
    }


def player_summary(name: str, games: list[PokerGame]) -> dict:
    wins = [game for game in games if game.winner == name]
    seconds = [game for game in games if game.second_place == name]
    first_payouts = [game_payouts(game)[0] for game in wins]
    second_payouts = [game_payouts(game)[1] for game in seconds]
    ordered = sorted(games, key=lambda game: (game.date, game.id))
    best_streak = current_streak = 0
    for game in ordered:
        if game.winner == name:
            current_streak += 1
            best_streak = max(best_streak, current_streak)
        else:
            current_streak = 0
    current_streak = 0
    for game in reversed(ordered):
        if game.winner != name:
            break
        current_streak += 1
    count = len(games)
    return {
        "games": count, "wins": len(wins), "seconds": len(seconds),
        "thirds": sum(game.third_place == name for game in games),
        "win_rate": round(len(wins) / count * 100, 1) if count else 0,
        "top2_rate": round((len(wins) + len(seconds)) / count * 100, 1) if count else 0,
        "bank_won": round(sum(amount for amount in first_payouts if amount is not None), 2),
        "second_place_payout": round(sum(amount for amount in second_payouts if amount is not None), 2),
        "unknown_payouts": first_payouts.count(None) + second_payouts.count(None),
        "best_win_streak": best_streak, "current_win_streak": current_streak,
        **{key: value for key, value in game_averages(games).items() if key not in {"games", "bank"}},
    }


def stats_game_query(session: Session, room_id: int, date_from: date | None = None, date_to: date | None = None):
    query = session.query(PokerGame).filter(
        PokerGame.room_id == room_id, PokerGame.is_archive.is_(False),
    ).options(selectinload(PokerGame.players), selectinload(PokerGame.player_rebuys))
    if date_from:
        query = query.filter(PokerGame.date >= date_from)
    if date_to:
        query = query.filter(PokerGame.date <= date_to)
    return query


def tracked_rebuys(game: PokerGame) -> dict[int, int] | None:
    if game.is_archive or not game.players or len(game.players) != game.players_count or game.rebuys is None:
        return None
    counts = {item.player_id: item.count for item in game.player_rebuys}
    player_ids = {player.id for player in game.players}
    if not counts.keys() <= player_ids or sum(counts.values()) != game.rebuys:
        return None
    return {player_id: counts.get(player_id, 0) for player_id in player_ids}


def rebuy_rankings(games: list[PokerGame]) -> dict:
    players = {}
    tracked_games = 0
    for game in games:
        counts = tracked_rebuys(game)
        if counts is None:
            continue
        tracked_games += 1
        for player in game.players:
            row = players.setdefault(player.id, {"player_id": player.id, "name": player.name, "total": 0, "tracked_games": 0})
            row["total"] += counts[player.id]
            row["tracked_games"] += 1

    ranked = [row for row in players.values() if row["total"] > 0]
    for row in ranked:
        row["average"] = row["total"] / row["tracked_games"]
    by_total = sorted(ranked, key=lambda row: (-row["total"], -row["average"], row["name"].casefold(), row["name"]))
    by_average = sorted(ranked, key=lambda row: (-row["average"], -row["total"], row["name"].casefold(), row["name"]))
    return {"by_total": by_total[:3], "by_average": by_average[:3], "tracked_games": tracked_games, "games": len(games)}


def player_rebuy_stats(player: Player, games: list[PokerGame]) -> dict:
    tracked_games = total = 0
    recent_games = []
    record = None
    for game in games:
        counts = tracked_rebuys(game)
        if counts is None:
            continue
        tracked_games += 1
        count = counts[player.id]
        total += count
        if count:
            entry = {**game_dict(game), "personal_rebuys": count}
            if len(recent_games) < 8:
                recent_games.append(entry)
            if record is None or count > record["personal_rebuys"]:
                record = entry
    return {"total": total, "average": total / tracked_games if tracked_games else None,
            "tracked_games": tracked_games, "games": len(games), "record": record, "recent_games": recent_games}


def season_start_for(day: date) -> date:
    if day <= FIRST_SEASON_END:
        return FIRST_SEASON_START
    if day >= FIFTH_SEASON_START:
        return date(day.year if day.month == 12 else day.year - 1, 12, 1)
    if day.month in {12, 1, 2, 3, 4, 5}:
        return date(day.year if day.month == 12 else day.year - 1, 12, 1)
    return date(day.year, 6, 1)


def season_end_for(start: date) -> date:
    if start == FIRST_SEASON_START:
        return FIRST_SEASON_END
    if start >= FIFTH_SEASON_START:
        return date(start.year + 1, 11, 30)
    return date(start.year + 1, 5, 31) if start.month == 12 else date(start.year, 11, 30)


def previous_season_start(start: date) -> date:
    if start == FIRST_SEASON_START:
        return FIRST_SEASON_START
    return season_start_for(start - timedelta(days=1))


def season_number(start: date) -> int:
    if start >= FIFTH_SEASON_START:
        return 5 + start.year - FIFTH_SEASON_START.year
    if start == FIRST_SEASON_START:
        return 1
    return 2 + 2 * (start.year - FIRST_SEASON_START.year) + int(start.month == 12)


def season_leaderboard(games: list[PokerGame], annual: bool, minimum_games: int) -> list[dict]:
    board = {}
    for game in games:
        if game.is_archive or (annual and (game.players_count or 0) < MIN_RANKED_PLAYERS):
            continue
        if annual:
            podium = (game.winner, game.second_place, game.third_place)
            bonus = round((game.players_count - 2.7) ** 2)
            game_points = {name: base + bonus for name, base in zip(podium, PODIUM_POINTS) if name}
        for player in game.players:
            name = player.name
            row = board.setdefault(player.id, {"player_id": player.id, "name": name, "games": 0, "wins": 0, "seconds": 0, "points": 0})
            row["games"] += 1
            row["wins"] += name == game.winner
            row["seconds"] += name == game.second_place
            if annual:
                row["thirds"] = row.get("thirds", 0) + (name == game.third_place)
                row["points"] += game_points.get(name, 0)

    for row in board.values():
        count = row["games"]
        row["eligible"] = count >= minimum_games
        if annual:
            row["points"] = row["points"] / count
        else:
            row["points"] = round(row["wins"] / count * 100 + .33 * (row["seconds"] / count * 100), 1)
    leaderboard = sorted(board.values(), key=lambda row: (not row["eligible"], -row["points"], -row["wins"], row["name"]))
    for row in leaderboard:
        row["points"] = round(row["points"], 1)
    return leaderboard


def season_label(start: date, first_game_date: date | None = None) -> str:
    if start == FIRST_SEASON_START:
        actual_start = first_game_date or start
        return f"{actual_start.strftime('%d.%m.%Y')} — {season_end_for(start).strftime('%d.%m.%Y')}"
    return f"{start.strftime('%d.%m.%Y')} — {season_end_for(start).strftime('%d.%m.%Y')}"


def season_data(session: Session, start: date, room_id: int) -> dict:
    end = season_end_for(start)
    date_filter = PokerGame.date <= end if start == FIRST_SEASON_START else PokerGame.date.between(start, end)
    games = session.query(PokerGame).filter(PokerGame.room_id == room_id, date_filter).options(selectinload(PokerGame.players)).all()
    today = date.today()
    is_current = start == season_start_for(today)
    is_finished = end < today
    annual = start >= FIFTH_SEASON_START
    minimum_games = MIN_RANKED_GAMES if annual else (0 if is_current else 5)
    leaderboard = season_leaderboard(games, annual, minimum_games if is_finished else 0)
    archive_games = [game for game in games if game.is_archive]
    archive_results: dict[str, dict] = {}
    archive_player_ids: dict[str, set] = {}
    names = archive_names(session, room_id) if archive_games else {}
    for game in archive_games:
        winner_payout, second_payout = game_payouts(game)
        podium = game_podium_ids(game, names)
        for name, player_id, place, payout, amount in (
            (game.winner, podium["winner"], "wins", "bank_won", winner_payout),
            (game.second_place, podium["second_place"], "seconds", "second_place_payout", second_payout),
        ):
            archive_player_ids.setdefault(name, set()).add(player_id)
            result = archive_results.setdefault(name, {
                "name": name, "wins": 0, "seconds": 0, "bank_won": 0, "second_place_payout": 0, "unknown_payouts": 0,
            })
            result[place] += 1
            if amount is None:
                result["unknown_payouts"] += 1
            else:
                result[payout] = round(result[payout] + amount, 2)
    for result in archive_results.values():
        result["top2"] = result["wins"] + result["seconds"]
        ids = archive_player_ids[result["name"]]
        result["player_id"] = next(iter(ids)) if len(ids) == 1 else None
    archive_results_list = sorted(archive_results.values(), key=lambda item: (-item["wins"], -item["seconds"], item["name"]))
    first_game_date = min((game.date for game in games), default=None)
    metadata = session.get(SeasonMetadata, {"room_id": room_id, "start": start})
    return {"start": start.isoformat(), "end": end.isoformat(), "label": season_label(start, first_game_date),
            "title": metadata.title if metadata else None,
            "image_url": f"/api/seasons/{start.isoformat()}/image" if metadata and metadata.image_data else None,
            "summary": game_averages(games), "leaderboard": leaderboard, "is_current": is_current,
            "minimum_games": minimum_games, "annual": annual, "is_finished": is_finished,
            "archive_games": len(archive_games), "archive_results": archive_results_list}


def save_game(payload: GamePayload, session: Session, room_id: int, game: PokerGame | None = None) -> PokerGame:
    if payload.winner == payload.second_place:
        raise HTTPException(422, "Победитель и второе место должны быть разными")
    if not payload.is_archive and len(payload.participants) != payload.players_count:
        raise HTTPException(422, "Число игроков должно совпадать с размером состава")
    if not payload.is_archive and (payload.winner not in payload.participants or payload.second_place not in payload.participants):
        raise HTTPException(422, "Победитель и второе место должны быть среди участников")
    if payload.date >= FIFTH_SEASON_START:
        if payload.players_count < MIN_RANKED_PLAYERS:
            raise HTTPException(422, f"Для игры нужно минимум {MIN_RANKED_PLAYERS} игрока")
        if not payload.is_archive and not payload.third_place:
            raise HTTPException(422, "Укажите третье место")
    elif payload.third_place:
        raise HTTPException(422, "Третье место учитывается начиная с пятого сезона")
    if payload.third_place:
        if payload.third_place in (payload.winner, payload.second_place):
            raise HTTPException(422, "Первые три места должны занимать разные игроки")
        if payload.players_count < 3 or (not payload.is_archive and payload.third_place not in payload.participants):
            raise HTTPException(422, "Третье место должно быть среди участников")
    legacy_total_only = (
        game is not None and not game.is_archive and game.rebuys == payload.rebuys
        and not game.player_rebuys and not payload.player_rebuys
    )
    if payload.is_archive and payload.player_rebuys:
        raise HTTPException(422, "В архивной игре ребаи не распределяются по игрокам")
    if not payload.is_archive and not legacy_total_only and (
        not set(payload.player_rebuys).issubset(payload.participants)
        or sum(payload.player_rebuys.values()) != payload.rebuys
    ):
        raise HTTPException(422, "Распределите все ребаи между участниками")
    city_name = payload.city.strip()
    # SQLite's lower() only handles ASCII reliably, so it cannot be used for
    # Russian city names. Check the exact name first, then compare in Python.
    city = session.query(City).filter(City.room_id == room_id, City.name == city_name).one_or_none()
    if not city:
        city = next((item for item in session.query(City).filter_by(room_id=room_id).all() if item.name.casefold() == city_name.casefold()), None)
    if not city:
        city = City(room_id=room_id, name=city_name)
        session.add(city)
    game = game or PokerGame(room_id=room_id)
    game.date, game.city, game.players_count = payload.date, city.name, payload.players_count
    old_podium = {field: (getattr(game, field), getattr(game, f"{field}_player_id")) for field in PODIUM_FIELDS}
    for field in PODIUM_FIELDS:
        setattr(game, field, getattr(payload, field))
    game.rebuys, game.buyin, game.big_blind = payload.rebuys, payload.buyin, payload.big_blind
    game.was_hookah = payload.was_hookah
    game.beer_liters = payload.beer_liters
    game.is_archive = payload.is_archive
    game.bank = round((payload.players_count + payload.rebuys) * payload.buyin, 2)
    game.description = payload.description or None
    session.add(game)
    game.players.clear()
    old_rebuys = {item.player_id: item for item in game.player_rebuys}
    players_by_name = {}
    for name in ([] if payload.is_archive else payload.participants):
        player = session.query(Player).filter_by(room_id=room_id, name=name).one_or_none()
        if not player:
            player = Player(room_id=room_id, name=name)
            session.add(player)
        game.players.append(player)
        players_by_name[name] = player
    session.flush()
    for field in PODIUM_FIELDS:
        name = getattr(payload, field)
        player = players_by_name.get(name)
        player_id = player.id if player else None
        if payload.is_archive and name:
            old_name, old_id = old_podium[field]
            player_id = old_id if old_name == name and old_id else archive_player_id(session, room_id, name)
        setattr(game, f"{field}_player_id", player_id)
    for name, count in payload.player_rebuys.items():
        player = players_by_name[name]
        existing = old_rebuys.pop(player.id, None)
        if existing is None:
            game.player_rebuys.append(GamePlayerRebuy(player=player, count=count))
        else:
            existing.count = count
    for item in old_rebuys.values():
        game.player_rebuys.remove(item)
    session.commit()
    session.refresh(game)
    return game


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/rooms")
def rooms(background: BackgroundTasks, user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    profile = sync_profile(session, user)
    if not profile.avatar_checked_at or profile.avatar_checked_at < time.time() - 900:
        background.add_task(refresh_avatar, profile.telegram_id)
    members = session.query(RoomMember).filter_by(telegram_id=telegram_id(user)).all()
    return [room_dict(member.room, member) for member in members]


@app.get("/api/me")
def me(user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    profile = sync_profile(session, user)
    return {"last_room_id": profile.last_room_id, "name": profile.name}


@app.put("/api/me/last-room", status_code=204)
def set_last_room(payload: LastRoomPayload, user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    if not session.get(RoomMember, (payload.room_id, telegram_id(user))):
        raise HTTPException(403, "Нет доступа к этой комнате")
    profile = sync_profile(session, user)
    profile.last_room_id = payload.room_id
    session.commit()


@app.get("/api/profiles/{version}/avatar")
def profile_avatar(version: str, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room, member = access
    visible = or_(RoomMember.player_id.is_not(None), RoomMember.telegram_id == member.telegram_id)
    if member.role == "owner":
        pending_ids = session.query(PlayerLinkRequest.telegram_id).filter_by(room_id=room.id, status="pending")
        visible = or_(visible, RoomMember.telegram_id.in_(pending_ids))
    profile = session.query(TelegramProfile).join(RoomMember, RoomMember.telegram_id == TelegramProfile.telegram_id).filter(
        RoomMember.room_id == room.id, TelegramProfile.avatar_version == version, visible,
    ).one_or_none()
    if not profile or not profile.avatar_data:
        raise HTTPException(404, "Аватар недоступен")
    return Response(content=profile.avatar_data, media_type="image/jpeg", headers={
        "Cache-Control": "private, max-age=300", "Vary": "X-Room-Id, X-Telegram-Init-Data",
    })


@app.get("/api/player-links")
def player_links(access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room, member = access
    requests = session.query(PlayerLinkRequest).filter_by(room_id=room.id).options(
        joinedload(PlayerLinkRequest.player), joinedload(PlayerLinkRequest.profile),
    )
    mine = requests.filter_by(telegram_id=member.telegram_id).order_by(PlayerLinkRequest.id.desc()).first()
    pending = requests.filter_by(status="pending").order_by(PlayerLinkRequest.id).all() if member.role == "owner" else []
    return {
        "request": link_request_dict(mine) if mine else None,
        "requests": [link_request_dict(item) for item in pending],
    }


def player_unavailable(session: Session, player_id: int) -> bool:
    return session.query(RoomMember.player_id).filter_by(player_id=player_id).first() is not None


def check_new_player_name(session: Session, room_id: int, name: str):
    duplicate = session.query(Player.id).filter(
        Player.room_id == room_id, func.unicode_casefold(Player.name) == name.casefold(),
    ).first()
    if duplicate:
        raise HTTPException(409, "Игрок с таким именем уже есть. Выберите его карточку.")


@app.post("/api/player-links", status_code=201)
def request_player_link(payload: PlayerLinkPayload, access: tuple[Room, RoomMember] = Depends(room_access),
                        user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    room_id, user_id = access[0].id, access[1].telegram_id
    sync_profile(session, user)
    session.connection().exec_driver_sql("BEGIN IMMEDIATE")
    member = session.get(RoomMember, (room_id, user_id), populate_existing=True)
    if member.player_id is not None:
        raise HTTPException(409, "У вас уже есть карточка в этой комнате")
    name = (payload.new_name or "").strip()
    if bool(payload.player_id) == bool(name):
        raise HTTPException(422, "Выберите карточку или укажите имя нового игрока")
    if payload.player_id:
        if not session.query(Player.id).filter_by(id=payload.player_id, room_id=room_id).first():
            raise HTTPException(404, "Игрок не найден")
        if player_unavailable(session, payload.player_id):
            raise HTTPException(409, "Карточка уже привязана")
    else:
        check_new_player_name(session, room_id, name)
    item = PlayerLinkRequest(room_id=room_id, telegram_id=user_id, player_id=payload.player_id, new_name=name or None)
    session.add(item)
    try:
        session.commit()
    except IntegrityError as error:
        raise HTTPException(409, "У вас уже есть заявка на рассмотрении") from error
    return link_request_dict(item)


@app.delete("/api/player-links/pending", status_code=204)
def cancel_player_link(access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    session.query(PlayerLinkRequest).filter_by(
        room_id=access[0].id, telegram_id=access[1].telegram_id, status="pending",
    ).update({"status": "cancelled"})
    session.commit()


@app.post("/api/player-links/{request_id}/{decision}", status_code=204)
def decide_player_link(request_id: int, decision: str, access: tuple[Room, RoomMember] = Depends(room_access),
                       session: Session = Depends(db_session)):
    require_owner(access)
    if decision not in ("approve", "reject"):
        raise HTTPException(404, "Действие не найдено")
    session.connection().exec_driver_sql("BEGIN IMMEDIATE")
    item = session.query(PlayerLinkRequest).filter_by(id=request_id, room_id=access[0].id).one_or_none()
    if not item:
        raise HTTPException(404, "Заявка не найдена")
    if item.status != "pending":
        raise HTTPException(409, "Заявка уже обработана")
    if decision == "reject":
        item.status = "rejected"
        session.commit()
        return
    member = session.get(RoomMember, (item.room_id, item.telegram_id))
    if not member or member.player_id is not None:
        raise HTTPException(409, "Участник недоступен или уже привязан")
    if item.player_id:
        if not item.player or item.player.room_id != item.room_id:
            raise HTTPException(404, "Игрок не найден")
        if player_unavailable(session, item.player_id):
            raise HTTPException(409, "Карточка уже привязана")
    else:
        check_new_player_name(session, item.room_id, item.new_name)
        item.player = Player(room_id=item.room_id, name=item.new_name)
        session.flush()
    member.player_id = item.player_id
    item.status = "approved"
    session.commit()


@app.delete("/api/player-links/players/{player_id}", status_code=204)
def unlink_player(player_id: int, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    require_owner(access)
    member = session.query(RoomMember).filter_by(room_id=access[0].id, player_id=player_id).one_or_none()
    if member:
        member.player_id = None
        session.query(PlayerLinkRequest).filter_by(
            room_id=member.room_id, telegram_id=member.telegram_id, status="approved",
        ).update({"status": "unlinked"})
        session.commit()


@app.get("/api/archive-player-links")
def archive_players(game_id: int | None = None, access: tuple[Room, RoomMember] = Depends(room_access),
                    session: Session = Depends(db_session)):
    require_owner(access)
    query = session.query(PokerGame).filter_by(room_id=access[0].id, is_archive=True)
    if game_id is not None:
        query = query.filter(PokerGame.id == game_id)
    else:
        query = query.filter(or_(*(
            getattr(PokerGame, field).is_not(None) & getattr(PokerGame, f"{field}_player_id").is_(None)
            for field in PODIUM_FIELDS
        )))
    games = query.order_by(PokerGame.date.desc(), PokerGame.id.desc()).all()
    names = archive_names(session, access[0].id) if games else {}
    review = []
    for game in games:
        podium = game_podium_ids(game, names)
        for field in PODIUM_FIELDS:
            name, player_id = getattr(game, field), podium[field]
            if name and (player_id is None or (game_id is not None and archive_place_needs_review(name, player_id, names))):
                review.append({"game_id": game.id, "date": game.date.isoformat(), "city": game.city,
                               "place": field, "name": name, "player_id": player_id})
    return review


@app.put("/api/archive-player-links/{game_id}/{place}", status_code=204)
def update_archive_player(game_id: int, place: str, payload: ArchivePlayerPayload,
                          access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    require_owner(access)
    session.connection().exec_driver_sql("BEGIN IMMEDIATE")
    game = session.query(PokerGame).filter_by(id=game_id, room_id=access[0].id, is_archive=True).one_or_none()
    if place not in PODIUM_FIELDS or not game or not getattr(game, place):
        raise HTTPException(404, "Архивный результат не найден")
    if payload.player_id is not None:
        if not session.query(Player.id).filter_by(id=payload.player_id, room_id=game.room_id).first():
            raise HTTPException(404, "Игрок не найден")
        podium = game_podium_ids(game, archive_names(session, game.room_id))
        if any(payload.player_id == podium[other] for other in PODIUM_FIELDS if other != place):
            raise HTTPException(409, "Этот игрок уже указан на другом месте")
    setattr(game, f"{place}_player_id", payload.player_id)
    session.commit()


@app.post("/api/rooms", status_code=201)
def create_room(payload: RoomPayload, user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    user_id = telegram_id(user)
    code = room_code()
    room = Room(name=payload.name, code_hash=code_hash(code), created_by_telegram_id=user_id)
    session.add(room)
    session.flush()
    member = RoomMember(room_id=room.id, telegram_id=user_id, role="owner")
    session.add(member)
    session.commit()
    return {"room": room_dict(room, member), "code": code}


@app.post("/api/rooms/join")
def join_room(payload: JoinRoomPayload, user: dict = Depends(telegram_user), session: Session = Depends(db_session)):
    room = session.query(Room).filter_by(code_hash=code_hash(payload.code)).one_or_none()
    if not room:
        raise HTTPException(404, "Комната с таким кодом не найдена")
    user_id = telegram_id(user)
    member = session.get(RoomMember, {"room_id": room.id, "telegram_id": user_id})
    if not member:
        member = RoomMember(room_id=room.id, telegram_id=user_id, role="member")
        session.add(member)
        session.commit()
    return {"room": room_dict(room, member)}


@app.post("/api/rooms/{room_id}/code")
def rotate_room_code(room_id: int, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room, member = access
    if room.id != room_id:
        raise HTTPException(404, "Комната не найдена")
    if member.role != "owner":
        raise HTTPException(403, "Только владелец может сменить код")
    code = room_code()
    room.code_hash = code_hash(code)
    session.commit()
    return {"code": code}


@app.get("/api/bootstrap")
def bootstrap(access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room_id = access[0].id
    games = session.query(PokerGame).filter_by(room_id=room_id).order_by(PokerGame.date.desc(), PokerGame.id.desc()).limit(5).all()
    players = room_players(session, room_id)
    stats_games = session.query(PokerGame).filter(PokerGame.room_id == room_id, PokerGame.is_archive.is_(False))
    total_games = stats_games.with_entities(func.count(PokerGame.id)).scalar() or 0
    total_bank = stats_games.with_entities(func.coalesce(func.sum(PokerGame.bank), 0)).scalar()
    leaders = stats_games.with_entities(PokerGame.winner, func.count(PokerGame.id).label("wins")).group_by(PokerGame.winner).order_by(func.count(PokerGame.id).desc()).limit(3).all()
    current_start = season_start_for(date.today())
    previous_start = previous_season_start(current_start)
    return {"recent_games": [game_dict(game) for game in games], "players": [player["name"] for player in players],
            "player_profiles": players, "my_player_id": access[1].player_id,
            "season_periods": {
                "current": {"date_from": current_start.isoformat(), "date_to": season_end_for(current_start).isoformat()},
                "previous": {"date_from": "" if previous_start == FIRST_SEASON_START else previous_start.isoformat(),
                             "date_to": season_end_for(previous_start).isoformat()},
            },
            "annual_season_start": FIFTH_SEASON_START.isoformat(),
            "minimum_ranked_players": MIN_RANKED_PLAYERS,
            "cities": sorted({row[0] for row in session.query(PokerGame.city).filter_by(room_id=room_id).all()} | {row[0] for row in session.query(City.name).filter_by(room_id=room_id).all()}),
            "summary": {"games": total_games, "bank": round(total_bank, 2), "leaders": [{"name": name, "wins": wins} for name, wins in leaders]}}


@app.get("/api/games")
def games(
    search: str = "", city: str = "", winner: str = "", participant: str = "",
    date_from: date | None = None, date_to: date | None = None,
    limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0), access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session),
):
    query = session.query(PokerGame).filter(PokerGame.room_id == access[0].id)
    search = search.strip()
    if search:
        columns = (PokerGame.city, PokerGame.winner, PokerGame.second_place)
        if session.get_bind().dialect.name == "sqlite":
            filters = [func.instr(func.unicode_casefold(column), search.casefold()) > 0 for column in columns]
        else:
            filters = [column.icontains(search, autoescape=True) for column in columns]
        for pattern in ("%d.%m.%Y", "%Y-%m-%d"):
            try:
                filters.append(PokerGame.date == datetime.strptime(search, pattern).date())
                break
            except ValueError:
                continue
        query = query.filter(or_(*filters))
    if city:
        query = query.filter(PokerGame.city == city)
    if winner:
        query = query.filter(PokerGame.winner == winner)
    if participant:
        query = query.join(PokerGame.players).filter(Player.name == participant)
    if date_from:
        query = query.filter(PokerGame.date >= date_from)
    if date_to:
        query = query.filter(PokerGame.date <= date_to)
    return [game_dict(game) for game in query.order_by(PokerGame.date.desc(), PokerGame.id.desc()).offset(offset).limit(limit).all()]


@app.get("/api/games/{game_id}")
def game(game_id: int, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    item = session.query(PokerGame).filter_by(id=game_id, room_id=access[0].id).one_or_none()
    if not item:
        raise HTTPException(404, "Игра не найдена")
    return game_details_dict(item, session)


@app.post("/api/games", status_code=201)
def create_game(payload: GamePayload, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    return game_details_dict(save_game(payload, session, access[0].id), session)


@app.put("/api/games/{game_id}")
def update_game(game_id: int, payload: GamePayload, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    item = session.query(PokerGame).filter_by(id=game_id, room_id=access[0].id).one_or_none()
    if not item:
        raise HTTPException(404, "Игра не найдена")
    return game_details_dict(save_game(payload, session, access[0].id, item), session)


@app.delete("/api/games/{game_id}", status_code=204)
def delete_game(game_id: int, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    item = session.query(PokerGame).filter_by(id=game_id, room_id=access[0].id).one_or_none()
    if not item:
        raise HTTPException(404, "Игра не найдена")
    session.delete(item)
    session.commit()


@app.post("/api/players", status_code=201)
def create_player(payload: PlayerPayload, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room_id = access[0].id
    existing = session.query(Player).filter(Player.room_id == room_id, Player.name == payload.name).one_or_none()
    if not existing:
        existing = next((item for item in session.query(Player).filter_by(room_id=room_id).all() if item.name.casefold() == payload.name.casefold()), None)
    if existing:
        raise HTTPException(409, "Игрок с таким именем уже есть")
    player = Player(room_id=room_id, name=payload.name)
    session.add(player)
    session.commit()
    return {"name": player.name}


@app.get("/api/players/{name:path}")
def player_stats(name: str, date_from: date | None = None, date_to: date | None = None, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room_id = access[0].id
    player = session.query(Player).filter_by(room_id=room_id, name=name).one_or_none()
    if not player:
        raise HTTPException(404, "Игрок не найден")
    return player_stats_data(session, player, date_from, date_to)


@app.get("/api/me/player-stats")
def my_player_stats(access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    room, member = access
    player = session.query(Player).filter_by(room_id=room.id, id=member.player_id).one_or_none()
    if not player:
        raise HTTPException(404, "У вас нет привязанной карточки в этой комнате")
    return player_stats_data(session, player)


def player_stats_data(session: Session, player: Player, date_from: date | None = None, date_to: date | None = None):
    name = player.name
    all_games = stats_game_query(session, player.room_id).filter(PokerGame.players.any(Player.id == player.id)).order_by(
        PokerGame.date.desc(), PokerGame.id.desc(),
    ).all()
    games = [game for game in all_games if (not date_from or game.date >= date_from) and (not date_to or game.date <= date_to)]
    season_start = season_start_for(date.today())
    season_end = season_end_for(season_start)
    previous_start = previous_season_start(season_start)
    previous_end = season_end_for(previous_start)
    season_games = [game for game in all_games if season_start <= game.date <= season_end]
    previous_games = [game for game in all_games if previous_start <= game.date <= previous_end]
    largest_win = max((game for game in games if game.winner == name), key=winning_payout_order, default=None)
    if largest_win and game_payouts(largest_win)[0] is None:
        largest_win = None
    return {"player_id": player.id, "name": name, **player_summary(name, games), "recent_games": [game_dict(game) for game in games[:8]],
            "personal_rebuys": player_rebuy_stats(player, games),
            "largest_win": game_dict(largest_win) if largest_win else None,
            "season_comparison": {"current": player_summary(name, season_games), "previous": player_summary(name, previous_games),
                                  "start": season_start.isoformat(), "end": season_end.isoformat()}}


@app.get("/api/stats/compare")
def compare_players(
    first: str, second: str, date_from: date | None = None, date_to: date | None = None,
    access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session),
):
    if first == second:
        raise HTTPException(422, "Выберите двух разных игроков")
    room_id = access[0].id
    players = {player.name: player for player in session.query(Player).filter(
        Player.room_id == room_id, Player.name.in_([first, second]),
    )}
    if len(players) != 2:
        raise HTTPException(404, "Игрок не найден")
    games = stats_game_query(session, room_id, date_from, date_to).filter(
        PokerGame.players.any(Player.id == players[first].id),
        PokerGame.players.any(Player.id == players[second].id),
    ).order_by(PokerGame.date.desc(), PokerGame.id.desc()).all()
    tracked = [counts for game in games if (counts := tracked_rebuys(game)) is not None]
    comparison = []
    for player in (players[first], players[second]):
        wins = sum(game.winner == player.name for game in games)
        seconds = sum(game.second_place == player.name for game in games)
        comparison.append({"name": player.name, "wins": wins, "top2": wins + seconds,
                           "thirds": sum(game.third_place == player.name for game in games),
                           "rebuys": sum(counts[player.id] for counts in tracked) if tracked else None})
    return {"games": len(games), "tracked_games": len(tracked),
            "players": comparison, "recent_games": [game_dict(game) for game in games[:8]]}


@app.get("/api/stats")
def stats_overview(date_from: date | None = None, date_to: date | None = None, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    games = stats_game_query(session, access[0].id, date_from, date_to).order_by(PokerGame.date.asc(), PokerGame.id.asc()).all()
    by_city: dict[str, list[PokerGame]] = {}
    by_month: dict[str, list[PokerGame]] = {}
    for game in games:
        by_city.setdefault(game.city, []).append(game)
        by_month.setdefault(game.date.strftime("%Y-%m"), []).append(game)
    cities = []
    for city_name, city_games in by_city.items():
        winners: dict[str, int] = {}
        for game in city_games:
            winners[game.winner] = winners.get(game.winner, 0) + 1
        leader, wins = max(winners.items(), key=lambda item: (item[1], item[0]))
        cities.append({"name": city_name, **game_averages(city_games), "leader": {"name": leader, "wins": wins}})
    months = [{"month": month, **game_averages(month_games)} for month, month_games in by_month.items()]
    biggest = max(games, key=lambda game: (game.bank, game.id), default=None)
    largest_wins: dict[str, PokerGame] = {}
    for game in games:
        order = winning_payout_order(game)
        if order[0] < 0:
            continue
        current = largest_wins.get(game.winner)
        if current is None or order > winning_payout_order(current):
            largest_wins[game.winner] = game
    return {"period": {"date_from": date_from.isoformat() if date_from else None, "date_to": date_to.isoformat() if date_to else None},
            "summary": {**game_averages(games), "thirds": sum(bool(game.third_place) for game in games)},
            "cities": sorted(cities, key=lambda item: (-item["games"], item["name"])),
            "months": months, "rebuy_rankings": rebuy_rankings(games), "records": {"biggest_game": game_dict(biggest) if biggest else None,
            "largest_wins": [{"name": name, "game": game_dict(game)} for name, game in sorted(largest_wins.items(), key=lambda item: (-winning_payout_order(item[1])[0], item[0]))]}}


@app.get("/api/seasons")
def seasons(access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    """Short, tappable summaries of the current and completed poker seasons."""
    current_start = season_start_for(date.today())
    starts = {current_start}
    room_id = access[0].id
    for game_date, in session.query(PokerGame.date).filter_by(room_id=room_id).all():
        starts.add(season_start_for(game_date))
    metadata = {item.start: item for item in session.query(SeasonMetadata).filter_by(room_id=room_id).all()}
    summaries = []
    for start in sorted(starts, reverse=True):
        data = season_data(session, start, room_id)
        podium = [player for player in data["leaderboard"] if player["eligible"]][:2] if data["is_current"] or data["is_finished"] else []
        item = metadata.get(start)
        summaries.append({"start": data["start"], "end": data["end"], "number": season_number(start), "label": data["label"], "title": item.title if item else None,
                          "image_url": f"/api/seasons/{start.isoformat()}/image" if item and item.image_data else None, "summary": data["summary"],
                          "is_current": data["is_current"], "is_finished": data["is_finished"], "winner": podium[0] if podium else None,
                          "second_place": podium[1] if len(podium) > 1 else None})
    return summaries


@app.get("/api/season")
def season(start: date | None = None, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    start = start or season_start_for(date.today())
    if start != season_start_for(start):
        raise HTTPException(422, "Укажите дату начала сезона")
    return season_data(session, start, access[0].id)


@app.get("/api/seasons/{start}/image")
def season_image(start: date, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    metadata = session.get(SeasonMetadata, {"room_id": access[0].id, "start": start})
    if not metadata or not metadata.image_data:
        raise HTTPException(404, "Фото сезона не найдено")
    return Response(metadata.image_data, media_type=metadata.image_mime or "image/jpeg")


@app.put("/api/seasons/{start}/metadata")
def update_season_metadata(start: date, payload: SeasonMetadataPayload, access: tuple[Room, RoomMember] = Depends(room_access), session: Session = Depends(db_session)):
    if start != season_start_for(start):
        raise HTTPException(422, "Укажите дату начала сезона")
    room_id = access[0].id
    metadata = session.get(SeasonMetadata, {"room_id": room_id, "start": start}) or SeasonMetadata(room_id=room_id, start=start)
    metadata.title = payload.title
    if payload.remove_image:
        metadata.image_data = metadata.image_mime = None
    if payload.image:
        try:
            header, encoded = payload.image.split(',', 1)
            mime = header.removeprefix('data:').removesuffix(';base64')
            image_data = base64.b64decode(encoded, validate=True)
        except (ValueError, base64.binascii.Error) as error:
            raise HTTPException(422, "Не удалось прочитать изображение") from error
        if mime not in {'image/jpeg', 'image/png', 'image/webp'} or not image_data or len(image_data) > 2_000_000:
            raise HTTPException(422, "Загрузите PNG, JPEG или WebP размером до 2 МБ")
        metadata.image_data, metadata.image_mime = image_data, mime
    session.add(metadata)
    session.commit()
    return {"title": metadata.title, "image_url": f"/api/seasons/{start.isoformat()}/image" if metadata.image_data else None}
