import React, {createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BarChart3, CalendarDays, ChevronDown, CircleHelp, Club, Cloud, Crown, Gamepad2, Pencil, Plus, Search, SlidersHorizontal, Trophy, Trash2, UserPlus, UserRound, Users, X} from 'lucide-react';
import './styles.css';
import './enhancements.css';
import './player-manager.css';
import './visualizations.css';
import './seasons.css';
import './motion.css';
import './season-photos.css';
import './transitions.css';
import './rooms.css';
import './refinement.css';
import './statistics.css';
import './telegram-profiles.css';

const tg = window.Telegram?.WebApp;
const passLogo = '/pass-bot-logo.png';
const api = async (path, {roomId, ...options} = {}) => {
  const response = await fetch(`/api${path}`, {...options, headers: {
    'Content-Type': 'application/json', 'X-Telegram-Init-Data': tg?.initData || '',
    ...(roomId ? {'X-Room-Id': String(roomId)} : {}), ...options.headers,
  }});
  if (!response.ok) {
    const {detail} = await response.json().catch(() => ({}));
    throw new Error(typeof detail === 'string' ? detail : response.status === 422
      ? 'Проверьте заполненные поля.' : 'Не удалось выполнить запрос.');
  }
  return response.status === 204 ? null : response.json();
};
function SecureImage({path, alt, roomId, fallback = <span className="image-placeholder" role="status">Фото сезона</span>}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl;
    setUrl('');
    fetch(path, {signal: controller.signal, headers: {
      'X-Telegram-Init-Data': tg?.initData || '', 'X-Room-Id': String(roomId),
    }}).then(response => {
      if (!response.ok) throw new Error();
      return response.blob();
    }).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {});
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [path, roomId]);
  return url ? <img src={url} alt={alt} onError={() => setUrl('')}/> : fallback;
}

const PlayerDirectory = createContext(null);

function Avatar({telegram}) {
  const {roomId} = useContext(PlayerDirectory);
  const path = telegram?.avatar_url;
  const placeholder = <UserRound size={15}/>;
  return <span className="telegram-avatar" aria-hidden="true">
    {path ? <SecureImage key={path} path={path} roomId={roomId} alt="" fallback={placeholder}/> : placeholder}
  </span>;
}

function PlayerIdentity({id, name, username = false, markMe = false}) {
  const {players, ownId} = useContext(PlayerDirectory);
  const player = players.get(id);
  const displayName = name || player?.name;
  if (!displayName) return null;
  return <span className="player-identity">
    <Avatar telegram={player?.telegram}/>
    <span className="player-identity-text">
      <span>{displayName}{markMe && id != null && id === ownId && <small className="telegram-self">Вы</small>}</span>
      {username && player?.telegram?.username && <small className="telegram-handle">@{player.telegram.username}</small>}
    </span>
  </span>;
}

const formatMoney = (value) => new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0}).format(value) + ' ₽';
const formatCompactCardBank = value => formatMoney(value).replace(/\s+/g, ' ');
const formatPayout = value => value == null ? '—' : value.toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' ₽';
const gameDate = value => new Date(`${value}T00:00:00`).toLocaleDateString('ru-RU', {day: 'numeric', month: 'short', year: 'numeric'});
const emptyFilters = () => ({city: '', winner: '', participant: '', date_from: '', date_to: ''});

function AnimatedNumber({value, format = number => Math.round(number)}) {
  const target = Number(value) || 0;
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setCurrent(target); return undefined; }
    let frame;
    const startedAt = performance.now();
    const duration = 700;
    const tick = now => { const progress = Math.min((now - startedAt) / duration, 1); setCurrent(target * (1 - Math.pow(1 - progress, 3))); if (progress < 1) frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return format(current);
}
function LoadingScreen({label}) { return <main className="center loading-screen"><div className="poker-chip" aria-hidden="true"><i>♠</i></div><span>{label}</span></main>; }
function useRequest(path, roomId, delay = 0, revision = 0) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api(path, {roomId, signal: controller.signal}).then(
        data => { if (!controller.signal.aborted) setResult({path, roomId, attempt, revision, data}); },
        error => { if (!controller.signal.aborted) setResult({path, roomId, attempt, revision, error: error.message}); },
      );
    }, delay);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, roomId, delay, attempt, revision]);
  const current = path && result?.path === path && result.roomId === roomId && result.attempt === attempt && result.revision === revision ? result : {};
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  return {...current, retry};
}

function RequestStatus({request, label = 'Загружаем…'}) {
  return request.error
    ? <div className="inline-error" role="alert"><p>{request.error}</p><button onClick={request.retry}>Повторить</button></div>
    : <p className="empty" role="status">{label}</p>;
}

function useTelegramBack(handler, confirmClosing = false) {
  const callback = useRef(handler);
  useEffect(() => { callback.current = handler; }, [handler]);
  const enabled = Boolean(handler);
  useEffect(() => {
    const back = tg?.BackButton;
    const press = () => callback.current?.();
    if (enabled) { back?.show(); back?.onClick(press); }
    if (confirmClosing) tg?.enableClosingConfirmation?.();
    return () => {
      if (enabled) { back?.offClick(press); back?.hide(); }
      if (confirmClosing) tg?.disableClosingConfirmation?.();
    };
  }, [enabled, confirmClosing]);
}

function App() {
  const request = useRequest('/rooms');
  const profile = useRequest('/me');
  const [addedRooms, setAddedRooms] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [picker, setPicker] = useState(false);
  const [newCode, setNewCode] = useState(null);
  const [selectionError, setSelectionError] = useState('');
  const selectionWrite = useRef(Promise.resolve());
  useEffect(() => {
    tg?.ready?.();
    tg?.expand?.();
    tg?.setHeaderColor?.('#111114');
    tg?.setBackgroundColor?.('#111114');
    tg?.setBottomBarColor?.('#111114');
  }, []);
  const rooms = [...(request.data || []), ...addedRooms.filter(room => !request.data?.some(item => item.id === room.id))];
  const room = rooms.find(item => item.id === (selectedId ?? profile.data?.last_room_id)) ?? (rooms.length === 1 ? rooms[0] : null);
  function select(item) {
    setSelectedId(item.id);
    setPicker(false);
    setSelectionError('');
    selectionWrite.current = selectionWrite.current.then(() =>
      api('/me/last-room', {method: 'PUT', body: JSON.stringify({room_id: item.id})}),
    ).catch(() => setSelectionError('Не удалось запомнить комнату. Выберите её ещё раз.'));
  }
  function add(item, code) {
    setAddedRooms(current => current.some(room => room.id === item.id) ? current : [...current, item]);
    if (code) setNewCode({roomId: item.id, code});
    select(item);
  }
  if (!request.data || !profile.data) {
    const failed = request.error ? request : profile;
    return failed.error ? <main className="center"><h1>PASS Stats</h1><RequestStatus request={failed}/></main> : <LoadingScreen label="Проверяем доступ…"/>;
  }
  const gate = <RoomGate rooms={rooms} onSelect={select} onCreated={({room, code}) => add(room, code)} onJoined={add} onCancel={room ? () => setPicker(false) : null}/>;
  if (!room) return gate;
  return <><div hidden={picker}>
    {selectionError && <p className="room-error room-selection-error" role="alert">{selectionError}</p>}
    <RoomScreen key={room.id} room={room} accountName={profile.data.name} onSwitch={() => setPicker(true)} initialCode={newCode?.roomId === room.id ? newCode.code : ''} onDismissCode={() => setNewCode(null)}/>
  </div>{picker && gate}</>;
}

function RoomScreen({room, accountName, onSwitch, initialCode, onDismissCode}) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('home');
  const [form, setForm] = useState(null);
  const [playerForm, setPlayerForm] = useState(false);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState('');
  const [invitation, setInvitation] = useState(initialCode);
  const [menu, setMenu] = useState(false);
  const [menuError, setMenuError] = useState('');
  const [rotating, setRotating] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [historyOptions, setHistoryOptions] = useState({search: '', filters: emptyFilters()});
  const [profilePanel, setProfilePanel] = useState(null);
  const [archiveGame, setArchiveGame] = useState(null);
  const bootstrap = useRequest('/bootstrap', room.id);
  const links = useRequest('/player-links', room.id);
  const directory = useMemo(() => ({
    roomId: room.id, ownId: data?.my_player_id,
    players: new Map(data?.player_profiles.map(player => [player.id, player])),
    idsByName: new Map(data?.player_profiles.map(player => [player.name, player.id])),
  }), [room.id, data]);
  const {retry: reloadBootstrap} = bootstrap;
  const {retry: reloadLinks} = links;
  useEffect(() => {
    function reloadProfile() {
      if (document.visibilityState === 'visible') {
        reloadBootstrap();
        reloadLinks();
      }
    }
    document.addEventListener('visibilitychange', reloadProfile);
    tg?.onEvent?.('activated', reloadProfile);
    return () => {
      document.removeEventListener('visibilitychange', reloadProfile);
      tg?.offEvent?.('activated', reloadProfile);
    };
  }, [reloadBootstrap, reloadLinks]);
  useEffect(() => { if (bootstrap.data) setData(bootstrap.data); }, [bootstrap.data]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  function changed(message) {
    bootstrap.retry();
    setHistoryVersion(value => value + 1);
    setNotice(message);
    tg?.HapticFeedback?.notificationOccurred?.('success');
  }
  async function rotateInvitation() {
    if (rotating || !confirm('Старый код перестанет работать. Создать новый?')) return;
    setRotating(true);
    setMenuError('');
    try {
      const result = await api(`/rooms/${room.id}/code`, {roomId: room.id, method: 'POST'});
      setInvitation(result.code);
      setMenu(false);
    } catch (error) { setMenuError(error.message); }
    finally { setRotating(false); }
  }
  function openNewGame() {
    const date = new Date();
    const localDate = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    const minPlayers = localDate >= data.annual_season_start ? data.minimum_ranked_players : 2;
    setForm({date: localDate, city: data.cities[0] || '', players_count: minPlayers, winner: '', second_place: '', third_place: '', participants: [], rebuys: 0, buyin: 350, big_blind: 10, was_hookah: false, beer_liters: 0, description: '', is_archive: false});
  }
  async function submit(payload) {
    await api(form.id ? `/games/${form.id}` : '/games', {roomId: room.id, method: form.id ? 'PUT' : 'POST', body: JSON.stringify(payload)});
    changed(form.id ? 'Изменения сохранены' : 'Игра добавлена');
    setForm(null);
    setDetail(null);
    setTab('games');
  }
  async function removeGame() {
    await api(`/games/${form.id}`, {roomId: room.id, method: 'DELETE'});
    changed('Игра удалена');
    setForm(null);
    setDetail(null);
  }
  if (!data) return bootstrap.error ? <main className="center"><RequestStatus request={bootstrap}/><button onClick={onSwitch}>Выбрать комнату</button></main> : <LoadingScreen label="Загружаем статистику…"/>;
  const tabs = [['home', Gamepad2, 'Главная'], ['games', CalendarDays, 'Игры'], ['season', Trophy, 'Сезон'], ['stats', BarChart3, 'Статистика']];
  const myPlayer = directory.players.get(data.my_player_id);
  const pending = links.data?.request?.status === 'pending';
  return <PlayerDirectory.Provider value={directory}><main>
    <header className="app-header">
      <img className="app-logo" src={passLogo} alt="PASS Stats"/>
      <button className="room-trigger" onClick={() => setMenu(!menu)} aria-expanded={menu}><span>{room.name}</span><ChevronDown size={16}/></button>
    </header>
    {menu && <section className="room-menu">
      <button onClick={onSwitch}>Сменить комнату</button>
      {room.role === 'owner' && <button disabled={rotating} onClick={rotateInvitation}>Новый код приглашения</button>}
      {room.role === 'owner' && <button onClick={() => {setMenu(false); setProfilePanel('manage');}}>Привязки игроков</button>}
      {menuError && <p className="room-error" role="alert">{menuError}</p>}
    </section>}
    {invitation && <section className="invitation"><strong>Код приглашения</strong><b>{invitation}</b>
      <button onClick={async () => {
        try { await navigator.clipboard.writeText(invitation); setNotice('Код скопирован'); }
        catch { setNotice('Выделите код и скопируйте вручную'); }
      }}>Скопировать код</button>
      <button onClick={() => { setInvitation(''); onDismissCode(); }}>Готово</button>
    </section>}
    <div className="tab-panel" key={tab}>
      {tab === 'home' && <button className="telegram-profile-entry" onClick={() => setProfilePanel(myPlayer ? 'stats' : 'link')}>
        {myPlayer ? <PlayerIdentity id={myPlayer.id} username/> : <Avatar/>}
        <span>{myPlayer ? 'Моя статистика' : pending ? 'Заявка на привязку' : 'Найти себя'}</span>
      </button>}
      {tab === 'home' && <Home data={data} onAdd={openNewGame} onAddPlayer={() => setPlayerForm(true)} onGames={() => setTab('games')} onGame={setDetail}/>}
      {tab === 'games' && <GameHistory version={historyVersion} roomId={room.id} options={historyOptions} setOptions={setHistoryOptions} cities={data.cities} players={data.players} onAdd={openNewGame} onEdit={setDetail}/>}
      {tab === 'season' && <RoomSeasons roomId={room.id}/>}
      {tab === 'stats' && <Stats players={data.players} roomId={room.id} seasonPeriods={data.season_periods}
        annualSeasonStart={data.annual_season_start} onGame={setDetail} revision={historyVersion}/>}
    </div>
    {detail && !form && <GameDetails id={detail} roomId={room.id} onClose={() => setDetail(null)} onEdit={setForm}
      onReviewArchive={room.role === 'owner' ? () => {setArchiveGame(detail); setDetail(null); setProfilePanel('archive');} : null}/>}
    {form && <GameForm game={form} players={data.players} cities={data.cities} annualSeasonStart={data.annual_season_start}
      rankedMinPlayers={data.minimum_ranked_players} onClose={() => setForm(null)} onSubmit={submit} onDelete={removeGame}/>}
    {playerForm && <PlayerForm roomId={room.id} onClose={() => setPlayerForm(false)} onCreated={() => { setPlayerForm(false); changed('Игрок добавлен'); }}/>}
    {profilePanel && !detail && <ProfilePanel key={profilePanel} mode={profilePanel} roomId={room.id} links={links} accountName={accountName}
      archiveGame={archiveGame} player={myPlayer} onClose={() => {
        setProfilePanel(null);
        if (archiveGame) {setDetail(archiveGame); setArchiveGame(null);}
      }} onGame={setDetail}
      onChanged={() => {links.retry(); bootstrap.retry();}} onMode={setProfilePanel}/>}
    {notice && <div className="notice" role="status">{notice}</div>}
    <nav aria-label="Разделы">{tabs.map(([key, Icon, label]) => <button className={tab === key ? 'active' : ''} aria-current={tab === key ? 'page' : undefined} onClick={() => { setTab(key); window.scrollTo(0, 0); }} key={key}><Icon size={20}/>{label}</button>)}</nav>
  </main></PlayerDirectory.Provider>;
}

function RoomSeasons({roomId}) {
  const [selection, setStart] = useState(null);
  const list = useRequest('/seasons', roomId);
  const start = selection ?? list.data?.find(item => item.is_current)?.start ?? '';
  const detail = useRequest(start ? `/season?start=${start}` : null, roomId);
  if (!list.data) return <RequestStatus request={list}/>;
  return <SeasonListV2Base roomId={roomId} season={detail.data} seasons={list.data} selectedStart={start} onSelect={setStart}
    detailRequest={detail} onSaved={() => { list.retry(); detail.retry(); }}/>;
}

const archivePlaces = {winner: '1-е место', second_place: '2-е место', third_place: '3-е место'};

function ArchivePlayerForm({item, players, disabled, onSave}) {
  const [selected, setSelected] = useState(String(item.player_id ?? ''));
  return <form className="telegram-panel-row" onSubmit={event => {
    event.preventDefault();
    onSave(item, Number(selected));
  }}>
    <strong>{item.name}</strong>
    <small>{gameDate(item.date)} · {item.city} · {archivePlaces[item.place]}</small>
    <label>Карточка игрока
      <select value={selected} onChange={event => setSelected(event.target.value)} required>
        <option value="">Выберите игрока</option>
        {players.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
      </select>
    </label>
    <button className="primary" type="submit" disabled={disabled || !selected}>Сопоставить</button>
    {item.player_id && <button type="button" disabled={disabled} onClick={() => onSave(item, null)}>Убрать сопоставление</button>}
  </form>;
}

function ProfilePanel({mode, roomId, player, links, accountName, archiveGame, onClose, onMode, onGame, onChanged}) {
  const {players} = useContext(PlayerDirectory);
  const roster = [...players.values()];
  const [selected, setSelected] = useState('');
  const [name, setName] = useState(() => (accountName || '').slice(0, 120));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const stats = useRequest(mode === 'stats' && player ? '/me/player-stats' : null, roomId);
  const archivePath = archiveGame ? `/archive-player-links?game_id=${archiveGame}` : '/archive-player-links';
  const archive = useRequest(mode === 'archive' || mode === 'manage' ? archivePath : null, roomId);
  useTelegramBack(onClose);
  async function mutate(path, method, payload) {
    setSaving(true);
    setError('');
    try {
      await api(path, {roomId, method, body: payload ? JSON.stringify(payload) : undefined});
      onChanged();
      if (mode === 'archive') archive.retry();
    } catch (failure) {
      setError(failure.message);
    } finally { setSaving(false); }
  }
  const mine = links.data?.request;
  const title = {stats: 'Моя статистика', link: 'Найти себя', manage: 'Привязки игроков', archive: 'Сверка архива'}[mode];
  return <div className="modal" role="dialog" aria-modal="true" aria-label={title}><section className="dialog-content telegram-panel">
    <div className="form-head"><h2>{title}</h2><button aria-label="Закрыть" onClick={onClose}>×</button></div>
    {error && <p className="room-error" role="alert">{error}</p>}
    {mode === 'stats' && (player
      ? stats.data
        ? <PlayerProfile stats={stats.data} showThirds={stats.data.thirds > 0} onGame={onGame}/>
        : <RequestStatus request={stats}/>
      : <p className="empty">Карточка больше не привязана.</p>)}
    {mode === 'link' && (!links.data
      ? <RequestStatus request={links}/>
      : player
        ? <button className="primary" onClick={() => onMode('stats')}>Открыть мою статистику</button>
        : mine?.status === 'pending'
          ? <div className="telegram-panel-row">
            <p role="status">Заявка на привязку «{mine.name}» ожидает подтверждения владельца.</p>
            <div className="telegram-panel-actions">
              <button onClick={onChanged} disabled={saving}>Обновить статус</button>
              <button onClick={() => mutate('/player-links/pending', 'DELETE')} disabled={saving}>Отменить заявку</button>
            </div>
          </div>
          : <form className="telegram-panel-row" onSubmit={event => {
            event.preventDefault();
            mutate('/player-links', 'POST', selected === 'new' ? {new_name: name} : {player_id: Number(selected)});
          }}>
            {mine?.status === 'rejected' && <p role="status">Владелец отклонил предыдущую заявку.</p>}
            <p>Выберите свою карточку, чтобы открыть статистику прошлых игр. Владелец комнаты подтвердит заявку.</p>
            <label>Ваша карточка
              <select value={selected} onChange={event => setSelected(event.target.value)} required>
                <option value="">Выберите игрока</option>
                {roster.filter(item => !item.linked).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                <option value="new">Моей карточки ещё нет</option>
              </select>
            </label>
            {selected === 'new' && <label>Имя в комнате<input value={name} onChange={event => setName(event.target.value)} maxLength={120} required/></label>}
            <button type="submit" className="primary" disabled={saving || !selected || (selected === 'new' && !name.trim())}>Отправить заявку</button>
          </form>)}
    {mode === 'manage' && <>
      <div className="telegram-panel-actions">
        <button onClick={onChanged} disabled={saving}>Обновить заявки</button>
        {(archive.data?.length > 0 || archive.error) && <button onClick={() => onMode('archive')}>Сверить архив</button>}
      </div>
      <h3>Заявки на привязку</h3>
      {!links.data ? <RequestStatus request={links}/> : links.data.requests.length === 0
        ? <p className="empty">Нет заявок на рассмотрении.</p>
        : links.data.requests.map(item => <article className="telegram-panel-row" key={item.id}>
          <strong>{item.name}{item.player_id ? '' : ' · новый игрок'}</strong>
          {item.telegram && <span className="player-identity">
            <Avatar telegram={item.telegram}/>
            <span className="player-identity-text">{item.telegram.name}
              {item.telegram.username && <small className="telegram-handle">@{item.telegram.username}</small>}
            </span>
          </span>}
          <div className="telegram-panel-actions">
            <button className="primary" disabled={saving} onClick={() => mutate(`/player-links/${item.id}/approve`, 'POST')}>Подтвердить</button>
            <button disabled={saving} onClick={() => mutate(`/player-links/${item.id}/reject`, 'POST')}>Отклонить</button>
          </div>
        </article>)}
      <h3>Привязанные игроки</h3>
      {roster.filter(item => item.linked).map(item => <article className="telegram-panel-row" key={item.id}>
        <PlayerIdentity id={item.id} username/>
        <button disabled={saving} onClick={() => {
          if (confirm(`Снять Telegram-привязку для «${item.name}»?`)) mutate(`/player-links/players/${item.id}`, 'DELETE');
        }}>Снять привязку</button>
      </article>)}
      {!roster.some(item => item.linked) && <p className="empty">Пока нет привязанных игроков.</p>}
    </>}
    {mode === 'archive' && <>
      {archiveGame ? <button onClick={onClose}>К деталям игры</button> : <button onClick={() => onMode('manage')}>К привязкам игроков</button>}
      {!archive.data ? <RequestStatus request={archive}/> : archive.data.length === 0
        ? <p className="empty">Все архивные места сопоставлены.</p>
        : archive.data.map(item => <ArchivePlayerForm key={`${item.game_id}-${item.place}`} item={item} players={roster} disabled={saving}
          onSave={(result, playerId) => mutate(`/archive-player-links/${result.game_id}/${result.place}`, 'PUT', {player_id: playerId})}/>)}
    </>}
  </section></div>;
}

function GameDetails({id, roomId, onClose, onEdit, onReviewArchive}) {
  const request = useRequest(`/games/${id}`, roomId);
  useTelegramBack(onClose);
  const game = request.data;
  return <div className="modal" role="dialog" aria-modal="true" aria-label="Детали игры"><section className="dialog-content">
    <div className="form-head"><h2>{game?.city || 'Детали игры'}</h2><button aria-label="Закрыть" onClick={onClose}>×</button></div>
    {game ? <>
      <p className="game-meta">{gameDate(game.date)}{game.is_archive && <> <span className="archive-badge">Архив</span></>}</p>
      <p className="bank">Банк <b>{formatMoney(game.bank)}</b></p>
      <dl className="game-facts">
        <dt>Победитель</dt><dd><PlayerIdentity id={game.podium_player_ids?.winner} name={game.winner}/></dd><dt>Выплата за 1-е место</dt><dd>{formatPayout(game.winner_payout)}</dd>
        <dt>Второе место</dt><dd><PlayerIdentity id={game.podium_player_ids?.second_place} name={game.second_place}/></dd><dt>Выплата за 2-е место</dt><dd>{formatPayout(game.second_place_payout)}</dd>
        {game.third_place && <><dt>Третье место</dt><dd><PlayerIdentity id={game.podium_player_ids?.third_place} name={game.third_place}/></dd></>}
        <dt>Игроков</dt><dd>{game.players_count}</dd><dt>Бай-ин</dt><dd>{formatMoney(game.buyin)}</dd>
        <dt>Ребаев</dt><dd>{game.rebuys}</dd><dt>Количество бобиков</dt><dd>{game.big_blind}</dd>
        <dt>Кальян</dt><dd>{game.was_hookah ? 'Да' : 'Нет'}</dd><dt>Пива, л</dt><dd>{game.beer_liters ?? 0}</dd>
      </dl>
      {!!game.participants?.length && <ul className="telegram-game-players" aria-label="Участники игры">{game.participants.map(name => <li key={name}>
        <PlayerIdentity id={game.participant_ids?.[name]} name={name}/>
        {game.player_rebuys?.[name] ? <small>+{game.player_rebuys[name]}</small> : null}
      </li>)}</ul>}
      {game.description && <p className="game-description">{game.description}</p>}
      {game.archive_review_available && onReviewArchive && <button className="telegram-archive-action" onClick={onReviewArchive}>Сопоставить призёров</button>}
      <button className="primary submit" onClick={() => onEdit(game)}><Pencil size={17}/>Редактировать</button>
    </> : <RequestStatus request={request}/>}
  </section></div>;
}

function RoomGate({rooms, onSelect, onCreated, onJoined, onCancel}) {
  useTelegramBack(onCancel);
  const [mode, setMode] = useState(rooms.length ? 'choose' : 'create');
  const [name, setName] = useState(''), [code, setCode] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const submit = async event => { event.preventDefault(); setError(''); setSaving(true); try { if (mode === 'create') onCreated(await api('/rooms', {method: 'POST', body: JSON.stringify({name})})); else onJoined((await api('/rooms/join', {method: 'POST', body: JSON.stringify({code})})).room); } catch (e) {setError(e.message);} finally {setSaving(false);} };
  return <main className="room-gate"><section className="hero room-gate__hero"><img className="room-gate__logo" src={passLogo} alt="PASS Stats"/><div><p>PRIVATE TABLE</p><h2>{rooms.length && mode === 'choose' ? 'Выберите комнату' : mode === 'create' ? 'Создайте свою комнату' : 'Войдите в комнату'}</h2><span>Приватная статистика вашей игры.</span></div></section>{mode === 'choose' && <section className="room-list">{rooms.map(item => <button key={item.id} onClick={() => onSelect(item)}><strong>{item.name}</strong><small>{item.role === 'owner' ? 'Владелец' : 'Участник'}</small></button>)}</section>}{mode !== 'choose' && <form className="room-form" onSubmit={submit}>{mode === 'create' ? <label>Название комнаты<input required maxLength="120" value={name} onChange={event => setName(event.target.value)} placeholder="Например, Покер по пятницам"/></label> : <label>Код приглашения<input required value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="POKER-…" autoCapitalize="characters"/></label>}{error && <p className="room-error">{error}</p>}<button className="primary" disabled={saving} type="submit">{saving ? 'Подождите…' : mode === 'create' ? 'Создать комнату' : 'Войти'}</button></form>}<section className="room-actions">{mode !== 'create' && <button onClick={() => setMode('create')}>Создать комнату</button>}{mode !== 'join' && <button onClick={() => setMode('join')}>Стать частью существующей</button>}{mode !== 'choose' && rooms.length > 0 && <button onClick={() => setMode('choose')}>Мои комнаты</button>}{onCancel && <button onClick={onCancel}>Отмена</button>}</section></main>
}
function Home({data, onAdd, onAddPlayer, onGames, onGame}) { return <><section className="home-actions"><button onClick={onAdd}><Club size={30}/><span>Новая игра</span></button><button onClick={onAddPlayer}><UserPlus size={30}/><span>Новый игрок</span></button></section><section className="metrics home-metrics"><Metric icon={<Gamepad2/>} label="Игр" value={data.summary.games}/><Metric icon={<Trophy/>} label="Общий банк" value={data.summary.bank} format={formatMoney} chips/></section><section className="section-title"><h3>Последние игры</h3><button onClick={onGames}>Все</button></section><GameCards games={data.recent_games} onEdit={onGame}/></> }
function Metric({icon, label, value, animated = false, format = item => Number.isInteger(value) ? Math.round(item) : item, chips = false}) { return <article className={`metric ${chips ? 'metric--bank' : ''}`}>{icon}<span>{label}</span><strong>{animated ? <AnimatedNumber value={value} format={format}/> : format(value)}</strong>{chips && <i className="chip-stack" aria-hidden="true"><b/><b/><b/></i>}</article> }
function Games({search, setSearch, filters, setFilters, cities, players, onAdd, children}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const update = (key, value) => setFilters({...filters, [key]: value});
  const clear = () => setFilters({city: '', winner: '', participant: '', date_from: '', date_to: ''});
  const activeFilters = Object.values(filters).filter(Boolean).length;
  return <><section className="section-title"><h2>История игр</h2><button className="round" onClick={onAdd} aria-label="Добавить игру"><Plus/></button></section><label className="search"><Search size={18}/><input aria-label="Поиск игр" value={search} onChange={e => setSearch(e.target.value)} placeholder="Город, дата или победитель"/></label><button className={`filter-toggle ${filtersOpen || activeFilters ? 'selected' : ''}`} onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal size={17}/>Фильтры{activeFilters ? ` (${activeFilters})` : ''}<ChevronDown size={16}/></button>{filtersOpen && <section className="filters"><label>Город<select aria-label="Город" value={filters.city} onChange={e => update('city', e.target.value)}><option value="">Все города</option>{cities.map(city => <option key={city} value={city}>{city}</option>)}</select></label><label>Победитель<select aria-label="Победитель" value={filters.winner} onChange={e => update('winner', e.target.value)}><option value="">Все победители</option>{players.map(player => <option key={player} value={player}>{player}</option>)}</select></label><label>Участник<select aria-label="Участник" value={filters.participant} onChange={e => update('participant', e.target.value)}><option value="">Любой участник</option>{players.map(player => <option key={player} value={player}>{player}</option>)}</select></label><label>С даты<input type="date" value={filters.date_from} onChange={e => update('date_from', e.target.value)}/></label><label>По дату<input type="date" value={filters.date_to} onChange={e => update('date_to', e.target.value)}/></label><button className="clear-filters" onClick={clear}><X size={15}/>Сбросить</button></section>}{children}</> }
function isFreshGame(game) {
  if (!game.created_at) return false;
  const timestamp = /Z$|[+-]\d{2}:\d{2}$/.test(game.created_at) ? game.created_at : game.created_at + 'Z';
  const age = Date.now() - new Date(timestamp).getTime();
  return age >= 0 && age < 3 * 86_400_000;
}
function GameCards({games, onEdit}) {
  return <section className="cards">{games.length ? games.map(game =>
    <button className="game" key={game.id} onClick={() => onEdit(game.id)}>
      <span className="game-details"><strong><Crown size={15}/>{game.winner}</strong>
        <span className="game-meta">{game.city}, {gameDate(game.date)}{game.was_hookah && <> <Cloud className="game-hookah" size={13} role="img" aria-label="Кальян"/></>}</span>
        {game.is_archive ? <span className="archive-badge">Архив</span> : isFreshGame(game) && <span className="new-game-badge">Новая</span>}
      </span>
      <span className="game-result"><b>{formatMoney(game.bank)}</b><span className="players"><Users size={14}/>{game.players_count}</span></span>
    </button>) : <p className="empty">Игр не найдено</p>}</section>;
}

function GameHistory({roomId, options, setOptions, version, ...props}) {
  const query = new URLSearchParams();
  Object.entries({...options.filters, search: options.search.trim()}).forEach(([key, value]) => { if (value) query.set(key, value); });
  return <Games {...props} {...options} setSearch={search => setOptions({...options, search})}
    setFilters={filters => setOptions({...options, filters})}>
    <PagedGames key={`${version}:${query}`} query={query.toString()} roomId={roomId} onEdit={props.onEdit}/>
  </Games>;
}
const PAGE_SIZE = 30;
function PagedGames({roomId, query, onEdit}) {
  const [offset, setOffset] = useState(0);
  const [previous, setPrevious] = useState([]);
  const request = useRequest(`/games?limit=${PAGE_SIZE + 1}&offset=${offset}&${query}`, roomId, offset ? 0 : 220);
  const next = request.data?.slice(0, PAGE_SIZE) || [];
  const visible = [...previous, ...next.filter(game => !previous.some(item => item.id === game.id))];
  return <>
    {(request.data || previous.length > 0) && <GameCards games={visible} onEdit={onEdit}/>}
    {!request.data && <RequestStatus request={request}/>}
    {request.data?.length > PAGE_SIZE && <button className="load-more" onClick={() => {
      setPrevious(visible);
      setOffset(offset + PAGE_SIZE);
    }}>Показать ещё</button>}
  </>;
}

function PlayerForm({roomId, onClose, onCreated}) {
  const [error, setError] = useState('');

  const [name, setName] = useState(''), [saving, setSaving] = useState(false);
  function close() { if (!saving && (!name.trim() || confirm('Закрыть без сохранения изменений?'))) onClose(); }
  useTelegramBack(close, Boolean(name.trim()));
  const submit = async event => { event.preventDefault(); if (!name.trim() || saving) return; setError(''); setSaving(true); try { await api('/players', {roomId, method: 'POST', body: JSON.stringify({name: name.trim()})}); await onCreated(); } catch (error) { setError(error.message); } finally { setSaving(false); } };
  return <div className="modal" role="dialog" aria-modal="true" aria-label="Новый игрок"><form className="player-form" onSubmit={submit}><section className="form-head"><div><p>НОВЫЙ ИГРОК</p><h2>Добавить игрока</h2></div><button type="button" aria-label="Закрыть" disabled={saving} onClick={close}>×</button></section><label>Имя игрока<input autoFocus value={name} onChange={event => setName(event.target.value)} placeholder="Введите имя" maxLength="120" required/></label>{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary submit" type="submit" disabled={saving}>{saving ? 'Добавляем…' : 'Добавить игрока'}</button></form></div>
}
const rebuyTitles = ['Король ребаев', 'Принц ребаев', 'Рыцарь ребаев'];
const averageFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 2});
const showAverage = value => averageFormat.format(value);

function RebuyPodium({ranking, onPlayer, average, setAverage}) {
  const leaders = average ? ranking.by_average : ranking.by_total;
  return <section className="rebuy-podium" aria-labelledby="rebuy-heading">
    <div className="section-title"><h3 id="rebuy-heading">Рейтинг по ребаям</h3></div>
    <div className="segments" aria-label="Сортировка рейтинга">
      <button aria-pressed={!average} onClick={() => setAverage(false)}>Всего</button>
      <button aria-pressed={average} onClick={() => setAverage(true)}>За игру</button>
    </div>
    {leaders.length > 0 ? <ol className="competition-podium" role="list">{leaders.map((player, index) =>
      <li key={player.name} data-place={index + 1}>
        <button className="rebuy-row podium-competitor" onClick={() => onPlayer(player.name)}>
          <strong className="podium-name"><PlayerIdentity id={player.player_id} name={player.name}/></strong>
          {!average && <small className="podium-title">{rebuyTitles[index]}</small>}
          <strong className="podium-score">{average ? showAverage(player.average) : player.total}</strong>
          <small className="podium-games">Игр: {player.tracked_games}</small>
          <span className="podium-step" aria-label={`${index + 1} место`}>{index + 1}</span>
        </button>
      </li>
    )}</ol> : <p className="empty">{ranking.tracked_games ? 'В учтённых играх за этот период ребаев не было.' : 'За этот период нет игр с подтверждёнными данными о ребаях.'}</p>}
    {!!ranking.games && <p className="game-meta">Учтено игр: {ranking.tracked_games} из {ranking.games}.</p>}
  </section>;
}

function StatGameLink({game, onGame, label, value}) {
  return <button className="stat-game-link" onClick={() => onGame(game.id)}>
    <span><strong>{label || game.city}</strong><small>{label ? `${game.city}, ` : ''}{gameDate(game.date)}</small></span>
    <b>{value}</b><ChevronDown size={15} aria-hidden="true"/>
  </button>;
}

function PlayerProfile({stats, showThirds, onGame}) {
  const rebuys = stats.personal_rebuys;
  return <section className="profile">
    <h2><PlayerIdentity id={stats.player_id} name={stats.name} username/></h2>
    <div className="metrics horizontal-metrics">
      <Metric icon={<Gamepad2/>} label="Игр" value={stats.games}/>
      <Metric icon={<Crown/>} label="Побед" value={stats.wins}/>
      <Metric icon={<Trophy/>} label="Топ‑2" value={`${stats.top2_rate}%`}/>
      <Metric icon={<BarChart3/>} label="Винрейт" value={`${stats.win_rate}%`}/>
    </div>
    <section className="section-title"><h3>Личные ребаи</h3></section>
    {rebuys.tracked_games ? <>
      <section className="player-facts">
        <span>Всего ребаев <b>{rebuys.total}</b></span>
        <span>За игру <b>{showAverage(rebuys.average)}</b></span>
      </section>
      {rebuys.record && <StatGameLink game={rebuys.record} onGame={onGame} label="Рекорд ребаев за игру" value={rebuys.record.personal_rebuys}/>}
    </> : <p className="empty">За этот период нет данных о личных ребаях.</p>}
    {!!rebuys.games && <p className="game-meta rebuy-coverage">Учтено игр: {rebuys.tracked_games} из {rebuys.games}.</p>}
    {!!rebuys.recent_games.length && <details className="period-picker">
      <summary>Последние игры с ребаями</summary>
      <div className="stat-game-list">{rebuys.recent_games.map(game => <StatGameLink key={game.id} game={game} onGame={onGame} value={`+${game.personal_rebuys}`}/>)}</div>
    </details>}
    <section className="section-title"><h3>Результаты</h3></section>
    <section className="player-facts">
      <span>Выплаты за 1-е место <b>{formatPayout(stats.bank_won)}</b></span>
      <span>Выплаты за 2-е место <b>{formatPayout(stats.second_place_payout)}</b></span>
      {showThirds && <span>Третьих мест <b>{stats.thirds}</b></span>}
      <span>Лучшая серия <b>{stats.best_win_streak}</b></span>
      <span>Текущая серия <b>{stats.current_win_streak}</b></span>
    </section>
    {!!stats.unknown_payouts && <p className="game-meta rebuy-coverage">Игр без данных для расчёта выплат: {stats.unknown_payouts}.</p>}
    {stats.largest_win && <StatGameLink game={stats.largest_win} onGame={onGame} label="Крупнейшая выплата за победу" value={formatPayout(stats.largest_win.winner_payout)}/>}
    <SeasonComparison data={stats.season_comparison}/>
    {!!stats.recent_games.length && <>
      <section className="section-title"><h3>Последние игры</h3></section>
      <GameCards games={stats.recent_games} onEdit={onGame}/>
    </>}
  </section>;
}

function PlayerComparison({players, roomId, query, invalidPeriod, showThirds, onGame, revision}) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const params = new URLSearchParams(query);
  params.set('first', first);
  params.set('second', second);
  const path = first && second && !invalidPeriod ? `/stats/compare?${params}` : null;
  const request = useRequest(path, roomId, 0, revision);
  const data = request.data;
  if (players.length < 2) return <p className="empty">Для сравнения нужно два игрока в комнате.</p>;
  const columns = [['wins', 'Победы'], ['top2', 'Топ‑2'], ...(showThirds ? [['thirds', 'Третьих мест']] : []), ['rebuys', 'Ребаи']];
  return <>
    <section className="compare-fields">
      {[['Первый игрок', first, setFirst, second], ['Второй игрок', second, setSecond, first]].map(([label, name, choose, other]) =>
        <label key={label}>{label}<select aria-label={label} value={name} onChange={event => choose(event.target.value)}>
          <option value="">Выберите</option>
          {players.map(player => <option key={player} value={player} disabled={player === other}>{player}</option>)}
        </select></label>)}
    </section>
    {path && !data && <RequestStatus request={request}/>}
    {data && (data.games ? <>
      <section className="compare-result">
        <h3>Совместные игры <b>{data.games}</b></h3>
        <table>
          <thead><tr><td/>{data.players.map(player => <th scope="col" key={player.name}>{player.name}</th>)}</tr></thead>
          <tbody>{columns.map(([key, label]) => <tr key={key}><th scope="row">{label}</th>{data.players.map(player =>
            <td key={player.name}>{player[key] ?? '—'}</td>)}</tr>)}</tbody>
        </table>
        <p className="game-meta">Данные о ребаях есть для {data.tracked_games} из {data.games} совместных игр.</p>
      </section>
      <section className="section-title"><h3>Последние встречи</h3></section>
      <GameCards games={data.recent_games} onEdit={onGame}/>
    </> : <p className="empty">В этом периоде нет совместных игр.</p>)}
  </>;
}

const monthLabel = value => new Date(`${value}-01T00:00:00`).toLocaleDateString('ru-RU', {month: 'short', year: 'numeric'});
const calendarMonth = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5));

function MonthlyBankTrend({months}) {
  const peak = months.reduce((highest, item) => item.bank > highest.bank ? item : highest);
  const desiredStep = Math.max(peak.bank / 5, 0.01);
  const magnitude = 10 ** Math.floor(Math.log10(desiredStep));
  const step = magnitude * [1, 2, 2.5, 5, 10].find(factor => factor >= desiredStep / magnitude);
  const intervalCount = Math.max(2, Math.ceil(peak.bank / step));
  const ceiling = step * intervalCount;
  const firstMonth = calendarMonth(months[0].month);
  const distance = calendarMonth(months.at(-1).month) - firstMonth;
  const points = months.map(item => ({
    x: distance ? 3 + (calendarMonth(item.month) - firstMonth) / distance * 94 : 50,
    y: 100 - item.bank / ceiling * 100,
  }));
  return <section className="monthly-trend" aria-label="Банк по месяцам">
    <p className="trend-peak">Пиковый банк: <b>{formatPayout(peak.bank)}</b> ({monthLabel(peak.month)})</p>
    <div className="trend-chart">
      <ul className="trend-scale" aria-label="Шкала банка">{Array.from({length: intervalCount + 1}, (_, index) =>
        <li key={index}>{formatPayout(ceiling - step * index)}</li>)}</ul>
      <div className="trend-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Изменение банка по месяцам">
          {Array.from({length: intervalCount + 1}, (_, index) => {
            const y = index * (100 / intervalCount);
            return <line key={index} x1="0" x2="100" y1={y} y2={y}/>;
          })}
          <polyline points={points.map(({x, y}) => `${x},${y}`).join(' ')}/>
        </svg>
        {points.map(({x, y}, index) => <i key={months[index].month} className="trend-dot" style={{left: `${x}%`, top: `${y}%`}} aria-hidden="true"/>)}
      </div>
    </div>
    <p className="game-meta trend-period">{monthLabel(months[0].month)}{distance > 0 && ` — ${monthLabel(months.at(-1).month)}`}</p>
    <details><summary>Показать помесячные цифры</summary><section>{months.map(item =>
      <article key={item.month}><span>{monthLabel(item.month)}</span><b>{formatPayout(item.bank)}</b>
        <small>Игр: {item.games}, игроков в среднем: {item.avg_players}</small></article>)}</section></details>
  </section>;
}

function Stats({players, roomId, seasonPeriods, annualSeasonStart, onGame, revision}) {
  const {idsByName} = useContext(PlayerDirectory);
  const [period, setPeriod] = useState({date_from: '', date_to: ''});
  const [view, setView] = useState('overview');
  const [selected, setSelected] = useState('');
  const [average, setAverage] = useState(false);
  const periodPicker = useRef(null);
  const selectPlayer = name => { setSelected(name); setView('players'); window.scrollTo(0, 0); };
  const query = useMemo(() => {
    const params = new URLSearchParams();
    Object.entries(period).forEach(([key, value]) => value && params.set(key, value));
    return params.toString();
  }, [period]);
  const invalidPeriod = period.date_from && period.date_to && period.date_from > period.date_to;
  const showThirds = !period.date_to || period.date_to >= annualSeasonStart;
  const overviewRequest = useRequest(view === 'overview' && !invalidPeriod ? `/stats?${query}` : null, roomId, 0, revision);
  const playerRequest = useRequest(view === 'players' && selected && !invalidPeriod ? `/players/${encodeURIComponent(selected)}?${query}` : null, roomId, 0, revision);
  const overview = overviewRequest.data;
  const stats = playerRequest.data;

  const setDate = (key, value) => setPeriod({...period, [key]: value});

  return <>
    <section className="section-title stats-heading"><h2>Статистика</h2></section>
    <div className="segments stats-tabs" aria-label="Тип статистики">{[['overview', 'Общая'], ['players', 'По игрокам'], ['compare', 'Сравнение']].map(([key, label]) => <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}</div>
    <details className="period-picker stats-period" ref={periodPicker}>
      <summary>{[period.date_from, period.date_to].filter(Boolean).map(gameDate).join(' — ') || 'За всё время'}</summary>
      <div className="period-shortcuts">{[
        ['За всё время', {date_from: '', date_to: ''}],
        ['Текущий сезон', seasonPeriods?.current],
        ['Прошлый сезон', seasonPeriods?.previous],
      ].filter(([, range]) => range).map(([label, range]) => <button key={label} onClick={() => {
        setPeriod(range);
        periodPicker.current.open = false;
      }}>{label}</button>)}</div>
      <section className="period"><label>С даты<input type="date" value={period.date_from} onChange={e => setDate('date_from', e.target.value)}/></label>
        <label>По дату<input type="date" value={period.date_to} onChange={e => setDate('date_to', e.target.value)}/></label></section>
    </details>
    {invalidPeriod && <p role="alert" className="inline-error">Начало периода должно быть раньше окончания.</p>}
    {!invalidPeriod && view === 'overview' && !overview && <RequestStatus request={overviewRequest}/>}
    {overview && <>
      {overview.rebuy_rankings && <RebuyPodium ranking={overview.rebuy_rankings} onPlayer={selectPlayer} average={average} setAverage={setAverage}/>}
      <section className="metrics stats-metrics horizontal-metrics"><Metric icon={<Gamepad2/>} label="Игр" value={overview.summary.games}/><Metric icon={<Trophy/>} label="Общий банк" value={overview.summary.bank} format={formatCompactCardBank}/><Metric icon={<Users/>} label="Среднее игроков" value={overview.summary.avg_players}/><Metric icon={<Plus/>} label="Среднее ребаев" value={overview.summary.avg_rebuys}/></section><div className="stats-extras"><span className="quiet-stat"><Cloud size={14}/>Дымных сессий: {overview.summary.hookah_sessions}</span><span className="quiet-stat">Пива выпито: {overview.summary.beer_liters} л</span>{showThirds && <span className="quiet-stat">Третьих мест записано: {overview.summary.thirds}</span>}</div>
      {overview.records.biggest_game ? <article className="record"><span>Рекордный банк</span><strong>{formatMoney(overview.records.biggest_game.bank)}</strong><small>{new Date(`${overview.records.biggest_game.date}T00:00:00`).toLocaleDateString('ru-RU')}, {overview.records.biggest_game.city}. Победил {overview.records.biggest_game.winner}</small></article> : <p className="empty">За этот период пока нет игр</p>}
      <section className="section-title"><h3>Города</h3></section>
      <section className="city-list">{overview.cities.map(city => <article key={city.name}>
        <div><strong>{city.name}</strong><small>Игр: {city.games}, средний банк: {formatMoney(city.avg_bank)}</small></div>
        <span><b className="city-leader-name" title={city.leader.name}>{city.leader.name}</b><small>Побед: {city.leader.wins}</small></span>
      </article>)}</section>
      <section className="section-title stats-subheading"><h3>Динамика по месяцам</h3></section>
      {overview.months.length ? <MonthlyBankTrend months={overview.months}/> : <p className="empty">За этот период пока нет игр</p>}
    </>}
    {view === 'players' && <>
    <section className="section-title"><h3>Игроки</h3></section>
    {!players.length && <p className="empty">В комнате пока нет игроков</p>}
    {selected && !stats && !invalidPeriod && <RequestStatus request={playerRequest}/>}
    <section className="chips">{players.map(name => <button onClick={() => setSelected(name)} className={selected === name ? 'selected' : ''} key={name}>
      <PlayerIdentity id={idsByName.get(name)} name={name}/>
    </button>)}</section>
    {stats && <PlayerProfile stats={stats} showThirds={showThirds} onGame={onGame}/>}
    </>}
    <div hidden={view !== 'compare'}><PlayerComparison players={players} roomId={roomId} query={query}
      invalidPeriod={invalidPeriod || view !== 'compare'} showThirds={showThirds} onGame={onGame} revision={revision}/></div>
  </>;
}

function SeasonComparison({data}) { const current = data.current, previous = data.previous; const winDelta = current.win_rate - previous.win_rate; const gamesDelta = current.games - previous.games; const sign = number => number > 0 ? '+' : ''; return <section className="comparison"><h3>Сравнение с прошлым сезоном</h3><p>Текущий: {new Date(`${data.start}T00:00:00`).toLocaleDateString('ru-RU')} — {new Date(`${data.end}T00:00:00`).toLocaleDateString('ru-RU')}</p><div><span>Игр <b>{current.games}</b><small>{sign(gamesDelta)}{gamesDelta} к прошлому</small></span><span>Винрейт <b>{current.win_rate}%</b><small>{sign(winDelta)}{winDelta.toFixed(1)} п.п.</small></span><span>Топ‑2 <b>{current.top2_rate}%</b><small>было {previous.top2_rate}%</small></span></div></section> }
function GameForm({game, players, cities, annualSeasonStart, rankedMinPlayers, onClose, onSubmit, onDelete}) {
  const {idsByName} = useContext(PlayerDirectory);
  const [value, setValue] = useState(game);
  const [newPlayer, setNewPlayer] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = value !== game || Boolean(newPlayer.trim());
  const participants = value.participants || [];
  const pool = [...new Set([...players, ...participants])];
  const rebuys = value.player_rebuys || {};
  const totalRebuys = Number(value.rebuys);
  const allocated = Object.values(rebuys).reduce((sum, count) => sum + count, 0);
  const legacyRebuys = game.id && !game.is_archive && !value.is_archive
    && game.rebuys === totalRebuys && totalRebuys > 0 && !Object.keys(game.player_rebuys || {}).length && !allocated;
  const playerCount = value.is_archive ? Number(value.players_count) : participants.length;
  const annual = value.date >= annualSeasonStart;
  const minPlayers = annual ? rankedMinPlayers : 2;
  const bank = (playerCount + totalRebuys) * Number(value.buyin || 0);
  function set(key, next) { setValue(current => ({...current, [key]: next})); }
  function close() {
    if (!saving && (!dirty || confirm('Закрыть без сохранения изменений?'))) onClose();
  }
  useTelegramBack(close, dirty);
  function updateParticipants(next) {
    setValue(current => ({...current, participants: next,
      winner: next.includes(current.winner) ? current.winner : '',
      second_place: next.includes(current.second_place) ? current.second_place : '',
      third_place: next.includes(current.third_place) ? current.third_place : '',
      player_rebuys: Object.fromEntries(Object.entries(rebuys).filter(([name]) => next.includes(name))),
    }));
  }
  function addPlayer() {
    const name = newPlayer.trim();
    if (!name) return;
    const existing = pool.find(player => player.toLocaleLowerCase('ru-RU') === name.toLocaleLowerCase('ru-RU'));
    if (!participants.includes(existing || name)) updateParticipants([...participants, existing || name]);
    setNewPlayer('');
  }
  async function run(action) {
    if (saving) return;
    setSaving(true);
    setError('');
    try { await action(); }
    catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }
  function save(event) {
    event.preventDefault();
    if (playerCount < minPlayers) return setError(`Для игры нужно минимум ${minPlayers} игрока.`);
    const winner = value.winner.trim();
    const secondPlace = value.second_place.trim();
    const thirdPlace = annual ? value.third_place?.trim() || null : null;
    if (winner === secondPlace || thirdPlace === winner || thirdPlace === secondPlace) return setError('Призовые места должны занимать разные игроки.');
    if (!value.is_archive && !legacyRebuys && allocated !== totalRebuys) return setError('Распределите все ребаи между участниками.');
    run(() => onSubmit({...value, city: value.city.trim(), winner, second_place: secondPlace, third_place: thirdPlace,
      players_count: playerCount, participants: value.is_archive ? [] : participants,
      player_rebuys: value.is_archive ? {} : rebuys, rebuys: totalRebuys,
      buyin: Number(value.buyin), big_blind: Number(value.big_blind), beer_liters: Number(value.beer_liters || 0),
    }));
  }
  const numberField = (label, key, min, max, step = 1) => <label>{label}<input type="number" min={min} max={max} step={step} value={value[key] ?? 0} onChange={event => set(key, event.target.value)} required/></label>;
  const place = (label, key, required = true) => <label>{label}{value.is_archive
    ? <input value={value[key] || ''} maxLength={120} onChange={event => set(key, event.target.value)} required={required}/>
    : <select aria-label={label} value={value[key] || ''} onChange={event => set(key, event.target.value)} required={required}><option value="">Выберите</option>
      {participants.map(name => <option key={name} disabled={['winner', 'second_place', ...(annual ? ['third_place'] : [])]
        .some(other => other !== key && value[other] === name)}>{name}</option>)}</select>}</label>;
  return <div className="modal" role="dialog" aria-modal="true" aria-label={game.id ? 'Редактировать игру' : 'Новая игра'}>
    <form className="game-form" onSubmit={save}>
      <div className="form-head"><h2>{game.id ? 'Редактировать игру' : 'Новая игра'}</h2><button type="button" aria-label="Закрыть" onClick={close}>×</button></div>
      <fieldset disabled={saving}>
        <div className="fields">
          <label>Дата<input type="date" value={value.date} onChange={event => set('date', event.target.value)} required/></label>
          <label>Город<input list="cities" value={value.city} maxLength={120} onChange={event => set('city', event.target.value)} required/>
            <datalist id="cities">{cities.map(city => <option key={city} value={city}/>)}</datalist></label>
        </div>
        <label className="archive-choice"><input type="checkbox" checked={value.is_archive} onChange={event => set('is_archive', event.target.checked)}/> Архивная игра: состав неизвестен</label>
        {value.is_archive ? <>
          <p className="game-meta">Архив будет виден в истории и сводке сезона. Личная и общая статистика его не учитывают.</p>
          <div className="fields">{numberField('Игроков', 'players_count', minPlayers)}</div>
        </> : <section className="form-section">
          <h3>Участники <span>{participants.length}</span></h3>
          {!!pool.length && <div className="chips">{pool.map(name => <button type="button" key={name} aria-pressed={participants.includes(name)}
            className={participants.includes(name) ? 'selected' : ''}
            onClick={() => updateParticipants(participants.includes(name) ? participants.filter(player => player !== name) : [...participants, name])}>
            <PlayerIdentity id={idsByName.get(name)} name={name}/>
          </button>)}</div>}
          <div className="inline-player"><label>Новый участник<input value={newPlayer} maxLength={120} onChange={event => setNewPlayer(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addPlayer(); } }} placeholder="Имя игрока"/></label>
            <button type="button" aria-label="Добавить участника" disabled={!newPlayer.trim()} onClick={addPlayer}><Plus size={19}/></button>
          </div>
        </section>}
        <div className="fields">{place('Победитель', 'winner')}{place('Второе место', 'second_place')}
          {annual && place('Третье место', 'third_place', !value.is_archive)}
        </div>
        <section className="form-section">
          <h3>Банк и ребаи</h3>
          <div className="fields">{numberField('Бай-ин, ₽', 'buyin', 0.01, undefined, 'any')}{numberField('Ребаев', 'rebuys', 0, 100)}</div>
          {!value.is_archive && (totalRebuys > 0 || allocated > 0) && <details className="form-extra">
            <summary>Распределить ребаи ({allocated} из {totalRebuys})</summary>
            {legacyRebuys && <p className="game-meta">В старой записи есть только общее количество. Распределение можно оставить пустым.</p>}
            <div className="rebuy-allocation__list">{participants.map(name => <div key={name}><span>{name}</span><section>
              <button type="button" aria-label={`Уменьшить ребаи: ${name}`} disabled={!rebuys[name]} onClick={() => set('player_rebuys', {...rebuys, [name]: (rebuys[name] || 0) - 1})}>−</button>
              <b>{rebuys[name] || 0}</b>
              <button type="button" aria-label={`Увеличить ребаи: ${name}`} disabled={allocated >= totalRebuys} onClick={() => set('player_rebuys', {...rebuys, [name]: (rebuys[name] || 0) + 1})}>+</button>
            </section></div>)}</div>
          </details>}
        </section>
        <details className="form-extra">
          <summary>Дополнительно</summary>
          <div className="fields">{numberField('Количество бобиков', 'big_blind', 0.01, undefined, 'any')}{numberField('Пива, л', 'beer_liters', 0, 100, 0.5)}</div>
          <label className="archive-choice"><input type="checkbox" checked={value.was_hookah} onChange={event => set('was_hookah', event.target.checked)}/> Был кальян</label>
          <label>Описание<textarea value={value.description || ''} maxLength={2000} onChange={event => set('description', event.target.value)} placeholder="Необязательно"/></label>
        </details>
        {game.id && <button type="button" className="danger" onClick={() => { if (confirm('Удалить игру без возможности восстановления?')) run(onDelete); }}><Trash2 size={16}/>Удалить игру</button>}
        <div className="form-actions">
          {error && <p className="inline-error" role="alert">{error}</p>}
          <p>Рассчитанный банк <b>{formatMoney(bank)}</b></p>
          <button className="primary submit" type="submit">{saving ? 'Подождите…' : game.id ? 'Сохранить изменения' : 'Сохранить игру'}</button>
        </div>
      </fieldset>
    </form>
  </div>;
}

function roman(number) { const values = [[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]; let result = ''; for (const [value, symbol] of values) { while (number >= value) { result += symbol; number -= value; } } return result; }
function PlacementCounts({wins, seconds, thirds}) {
  const counts = thirds == null ? [wins, seconds] : [wins, seconds, thirds];
  return <dl className="placement-counts" aria-label="Занятые места">
    {counts.map((count, index) => <div key={index} data-finish={index + 1}>
      <dt>{index + 1}-е<span className="placement-label-detail"> место</span></dt>
      <dd>{count}</dd>
    </div>)}
  </dl>;
}

function ArchiveResults({season}) {
  if (!season?.archive_games) return null;
  return <section className="archive-results">
    <h3>Архивные результаты</h3>
    <p>{season.archive_games} игр без подтверждённого состава. Это не рейтинг и не влияет на статистику игроков.</p>
    <section>{season.archive_results.map(item => <article key={item.name}>
      <strong><PlayerIdentity id={item.player_id} name={item.name}/><small>Топ‑2: {item.top2}, выплаты: {formatPayout(item.bank_won + item.second_place_payout)}
        {item.unknown_payouts > 0 && `, без данных: ${item.unknown_payouts}`}</small></strong>
      <PlacementCounts wins={item.wins} seconds={item.seconds}/>
    </article>)}</section>
  </section>;
}

function SeasonFinishers({winner, secondPlace}) {
  return <span className="season-podium">
    {[winner, secondPlace].map((player, index) => player && <span className="season-finisher" key={player.player_id} data-finish={index + 1}>
      <span className="season-finisher-label">{index + 1}-е место</span>
      <strong><PlayerIdentity id={player.player_id} name={player.name} markMe/></strong>
    </span>)}
  </span>;
}

function SeasonScoringHelp({annual}) {
  const [visibility, setVisibility] = useState('closed');
  const helpId = useId();
  const visible = visibility !== 'closed';
  return <section className="season-ranking-help"
    onPointerLeave={() => setVisibility(value => value === 'preview' ? 'closed' : value)}
    onKeyDown={event => {
      if (event.key === 'Escape') setVisibility('closed');
    }}>
    <div className="season-ranking-heading">
      <h3>Рейтинг сезона</h3>
      <button type="button" className="season-scoring-button" aria-label="Как считаются очки"
        aria-expanded={visible} aria-controls={helpId}
        onPointerEnter={event => {
          if (event.pointerType === 'mouse') setVisibility(value => value === 'closed' ? 'preview' : value);
        }}
        onClick={() => setVisibility(value => value === 'open' ? 'closed' : 'open')}>
        <CircleHelp size={18} aria-hidden="true"/>
      </button>
    </div>
    <div id={helpId} className="season-scoring-details" hidden={!visible}>
      {annual ? <>
        <p><strong>Очки сезона = сумма очков за игры ÷ число сыгранных игр</strong>, включая игры с нулём очков.</p>
        <p>За 1-е, 2-е и 3-е места начисляется 100, 35 и 0 базовых очков соответственно. К ним прибавляется бонус: (число игроков − 2,7)² с округлением до целого.</p>
        <p>За 4-е место и ниже начисляется 0 очков.</p>
      </> : <p><strong>Очки сезона = процент побед + 0,33 × процент вторых мест.</strong></p>}
    </div>
  </section>;
}

function SeasonLeaderboard({players, annual}) {
  const leaders = players.filter(player => player.eligible).slice(0, 3);
  const podium = leaders.length === 3 ? leaders : [];
  const onPodium = new Set(podium.map(player => player.name));
  return <>
    <SeasonScoringHelp annual={annual}/>
    {podium.length > 0 && <ol className="competition-podium" aria-label="Три лидера сезона" role="list">{podium.map((player, index) =>
      <li key={player.name} data-place={index + 1}>
        <div className="podium-competitor">
          <strong className="podium-name"><PlayerIdentity id={player.player_id} name={player.name} markMe/></strong>
          <strong className="podium-score">{showAverage(player.points)}</strong>
          <small className="podium-games">Игр: {player.games}</small>
          <PlacementCounts wins={player.wins} seconds={player.seconds} thirds={annual ? player.thirds : undefined}/>
          <span className="podium-step" aria-label={`${index + 1} место`}>{index + 1}</span>
        </div>
      </li>
    )}</ol>}
    <section className="leaderboard">{players.map((player, index) => onPodium.has(player.name) ? null :
      <article key={player.name} className={player.eligible ? '' : 'leaderboard-ineligible'}>
        <b>{player.eligible ? index + 1 : '—'}</b>
        <div className="leaderboard-player">
          <div className="leaderboard-player-name">
            <PlayerIdentity id={player.player_id} name={player.name} markMe/>{!player.eligible && <small className="ineligible-badge">Вне зачёта</small>}
          </div>
          <div className="leaderboard-player-stats">
            <small className="leaderboard-games">Игр: {player.games}</small>
            <PlacementCounts wins={player.wins} seconds={player.seconds} thirds={annual ? player.thirds : undefined}/>
          </div>
        </div>
        <strong>{showAverage(player.points)}</strong>
      </article>)}</section>
  </>;
}

function SeasonListV2Base({roomId, season, seasons, selectedStart, onSelect, detailRequest, onSaved}) {
  const [editing, setEditing] = useState(false), [title, setTitle] = useState(''), [image, setImage] = useState(null), [preview, setPreview] = useState(null);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  useTelegramBack(preview ? () => setPreview(null) : null);
  const current = seasons.find(item => item.is_current) || seasons[0];
  const selected = selectedStart ? season : null;
  const now = new Date();
  const currentStart = current && new Date(`${current.start}T00:00:00`);
  const currentEnd = current && new Date(`${current.end}T23:59:59`);
  const isCurrentSeason = current && now >= new Date(`${current.start}T00:00:00`) && now <= currentEnd;
  const daysLeft = isCurrentSeason ? Math.max(0, Math.ceil((currentEnd.getTime() - now.getTime()) / 86400000)) : null;
  const seasonProgress = isCurrentSeason ? Math.min(1, Math.max(0, (now.getTime() - currentStart.getTime()) / (currentEnd.getTime() - currentStart.getTime()))) : 0;
  useEffect(() => { setTitle(selected?.title || ''); setImage(null); setEditing(false); }, [selected?.start, selected?.title]);
  const chooseImage = event => {
    const file = event.target.files?.[0];
    if (!file) return setImage(null);
    setImage(null);
    if (file.size > 2_000_000) { event.target.value = ''; return setError('Выберите изображение до 2 МБ.'); }
    setError('');
    const reader = new FileReader();
    reader.onload = () => setImage(reader.result);
    reader.onerror = () => setError('Не удалось прочитать фото.');
    reader.readAsDataURL(file);
  };
  const save = async event => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api(`/seasons/${selected.start}/metadata`, {roomId, method: 'PUT', body: JSON.stringify({title, image})});
      setEditing(false);
      onSaved();
    } catch (error) { setError(error.message); }
    finally { setSaving(false); }
  };
  return <>
    {isCurrentSeason && <section className="season-countdown" style={{'--season-progress': seasonProgress}}><p>ТЕКУЩИЙ СЕЗОН</p><strong>{daysLeft} {daysLeft % 10 === 1 && daysLeft % 100 !== 11 ? 'день' : daysLeft % 10 >= 2 && daysLeft % 10 <= 4 && (daysLeft % 100 < 10 || daysLeft % 100 >= 20) ? 'дня' : 'дней'} до конца</strong><div className="season-progress" role="progressbar" aria-label="Прогресс сезона" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(seasonProgress * 100)}><span/></div><small>{current.label} (прошло {Math.round(seasonProgress * 100)}%)</small></section>}
    <section className="section-title"><h2>Сезоны</h2></section>
    <section className="season-list">{seasons.map(item => {
      const isExpanded = selectedStart === item.start;
      return <article key={item.start} className={isExpanded ? 'expanded' : ''}>
        <button className="season-summary" aria-expanded={isExpanded} onClick={() => onSelect(isExpanded ? '' : item.start)}>
          <span>{roman(item.number)} {item.title || 'сезон'}</span>
          <small className="season-summary-meta">
            <span>{item.label}</span>{' '}
            {!item.is_finished && <span>Игр: {item.summary.games}</span>}
            <span>Банк: {formatMoney(item.summary.bank)}</span>
          </small>
          {item.is_finished && (item.winner || item.second_place) && <SeasonFinishers winner={item.winner} secondPlace={item.second_place}/>}
          <b>{isExpanded ? 'Свернуть' : 'Подробнее'}</b>
        </button>
        {isExpanded && !selected && <RequestStatus request={detailRequest}/>}
        {isExpanded && selected && <section className="season-expanded">
          {selected.image_url && <button className="season-cover season-detail-cover" onClick={() => setPreview(selected.image_url)}><SecureImage roomId={roomId} path={selected.image_url} alt="Фото сезона"/></button>}
          <button className="season-edit-toggle" onClick={() => { setEditing(!editing); setError(''); }} aria-label="Настроить название и фото сезона" aria-expanded={editing}><Pencil size={16}/> Настроить сезон</button>
          {editing && <form className="season-editor" onSubmit={save}><input value={title} onChange={event => setTitle(event.target.value)} aria-label="Название сезона" placeholder="Название сезона" maxLength="120"/><label>Фото<input type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseImage}/></label>{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary" type="submit" disabled={saving}>Сохранить</button></form>}
          <div className="metrics season-metrics horizontal-metrics"><Metric icon={<Gamepad2/>} label="Игр" value={selected.summary.games} animated/><Metric icon={<Trophy/>} label="Общий банк" value={selected.summary.bank} format={formatCompactCardBank} animated/><Metric icon={<Users/>} label="В среднем игроков" value={selected.summary.avg_players}/><Metric icon={<Plus/>} label="В среднем ребаев" value={selected.summary.avg_rebuys}/></div>
          <SeasonLeaderboard players={selected.leaderboard} annual={selected.annual}/>
          <ArchiveResults season={selected}/>
        </section>}
      </article>;
    })}</section>
    {preview && <div className="photo-preview" role="dialog" aria-label="Фото сезона"><button className="photo-close" onClick={() => setPreview(null)} aria-label="Закрыть фото">×</button><SecureImage roomId={roomId} path={preview} alt="Фото сезона"/></div>}
  </>;
}

createRoot(document.getElementById('root')).render(<App/>);
