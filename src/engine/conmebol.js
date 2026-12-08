// Copa Libertadores y Copa Sudamericana: cada uno de los 4 cupos chilenos
// clasificados (ver international.js) corre su PROPIO grupo/llave de forma
// independiente, contra rivales ficticios generados (no se simula el torneo
// real completo con todos los clubes de Sudamerica). Fase de grupos: el
// clasificado chileno + 3 rivales generados, todos contra todos a partido
// unico. Nocaut: ida y vuelta (localia invertida en la vuelta) excepto la
// final, que es partido unico a sede neutral - igual filosofia que
// copa-liga.js (grupos + llaves ida/vuelta) y copa.js (nocaut simple), un solo
// modulo parametrizado por competencia porque las reglas de grupo son
// identicas entre Libertadores y Sudamericana (solo cambia la profundidad del
// nocaut y el nivel del rival).
//
// Los rivales ficticios son filas reales de clubs/players (active = 0, nunca
// apareren en nada domestico - sorteos, fixtures, mercado) para que el motor
// de partido en vivo (live-match.js) funcione sin modificaciones: siempre
// consulta clubs/players por id, sea el club real o generado.
const { pick, randInt } = require('./random');
const { estimateRating, estimatePotential } = require('./rating-estimate');
const { generateRoundRobin } = require('./fixtures');
const { simulateMatch, decidePenalties } = require('./match');
const { recordMatchStats } = require('./finalize-match');

const KO_STAGES = {
  Libertadores: ['octavos', 'cuartos', 'semifinal', 'final'],
  Sudamericana: ['dieciseisavos', 'octavos', 'cuartos', 'semifinal', 'final'],
};

// Nivel base de rival (ver rating-estimate.js's estimateRating): Libertadores
// es la copa mas fuerte, Sudamericana un escalon por debajo.
const BASE_LEVEL = { Libertadores: 2, Sudamericana: 1 };

const STAGE_ORDER = {
  previa: 0,
  grupo: 1,
  dieciseisavos: 2,
  octavos: 3,
  cuartos: 4,
  semifinal: 5,
  final: 6,
};

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Nombres genericos sudamericanos, usados SOLO para los planteles de clubes
// ficticios de Libertadores/Sudamericana. Nunca representan a un futbolista
// real (igual disclaimer que youth.js's FIRST_NAMES/LAST_NAMES).
const FOREIGN_FIRST_NAMES = [
  'Carlos', 'Luis', 'Jorge', 'Ricardo', 'Fernando', 'Diego', 'Gustavo', 'Marcelo',
  'Rodrigo', 'Andrés', 'Pablo', 'Mauricio', 'Juan', 'Óscar', 'Wilson', 'Rafael',
  'Thiago', 'Bruno', 'Gabriel', 'Leandro', 'Emerson', 'Anderson', 'Washington', 'Néstor',
];
const FOREIGN_LAST_NAMES = [
  'Fernández', 'Gómez', 'Rodríguez', 'Pereira', 'Acosta', 'Ramírez', 'Cáceres', 'Núñez',
  'Villalba', 'Duarte', 'Ortiz', 'Medina', 'Benítez', 'Almeida', 'Souza', 'Oliveira',
  'Santos', 'Ibarra', 'Quispe', 'Mamani', 'Rivas', 'Paredes', 'Insaurralde', 'Cordero',
];

const CONMEBOL_COUNTRIES = [
  'Argentina', 'Brasil', 'Uruguay', 'Paraguay', 'Bolivia', 'Perú', 'Ecuador', 'Colombia', 'Venezuela',
];

const CLUB_NAME_PREFIXES = [
  'Deportivo', 'Atlético', 'Sporting', 'Racing', 'Club Social', 'Unión', 'Independiente', 'Nacional', 'Always Ready', 'Universidad',
];
const CLUB_NAME_SUFFIXES = [
  'del Plata', 'Central', 'San Martín', 'Boyacá', 'Cochabamba', 'Guayaquil', 'Barranquilla', 'Zulia', 'Oriente', 'del Sur',
  'Andino', 'Metropolitano', 'Pacífico', 'Norte', 'Junín',
];

function generateForeignName() {
  return `${pick(FOREIGN_FIRST_NAMES)} ${pick(FOREIGN_LAST_NAMES)}`;
}

async function generateUniqueClubName(db) {
  for (let i = 0; i < 20; i++) {
    const name = `${pick(CLUB_NAME_PREFIXES)} ${pick(CLUB_NAME_SUFFIXES)}`;
    const existing = await db.prepare('SELECT COUNT(*) as c FROM clubs WHERE name = ?').get(name);
    if (existing.c === 0) return name;
  }
  return `Club Conmebol ${Date.now()}`;
}

// Genera un club rival ficticio completo (fila en clubs con active = 0 +
// plantel de 18 jugadores: 2 POR, 6 DEF, 6 MED, 4 DEL - alcanza para cualquier
// formacion de formations.js). baseLevel calibra la fuerza via
// rating-estimate.js's estimateRating (igual patron que para jugadores
// reales, solo cambia el nivel base segun la competencia).
async function generateForeignClub(db, { baseLevel, seasonYear }) {
  const country = pick(CONMEBOL_COUNTRIES);
  const name = await generateUniqueClubName(db);
  const shortName = name.length > 16 ? name.split(' ').slice(0, 2).join(' ') : name;

  const info = await db
    .prepare(
      `INSERT INTO clubs (name, short_name, division, city, stadium, founded_year, active, budget, country)
       VALUES (?, ?, 'Primera A', NULL, NULL, ?, 0, 0, ?)`
    )
    .run(name, shortName, randInt(1900, 1985), country);
  const clubId = info.lastInsertRowid;

  const composition = [
    ...Array(2).fill('Portero'),
    ...Array(6).fill('Defensa'),
    ...Array(6).fill('Mediocampista'),
    ...Array(4).fill('Delantero'),
  ];
  const insertPlayer = db.prepare(
    `INSERT INTO players (club_id, full_name, birth_date, nationality, position, shirt_number, rating, potential, status, is_real_player, created_at_season)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'activo', 0, ?)`
  );
  for (let i = 0; i < composition.length; i++) {
    const position = composition[i];
    const age = randInt(19, 33);
    const rating = estimateRating({ age, baseLevel });
    const potential = estimatePotential(rating, age);
    await insertPlayer.run(
      clubId,
      generateForeignName(),
      `${seasonYear - age}-06-15`,
      country,
      position,
      i + 1,
      rating,
      potential,
      seasonYear
    );
  }
  return clubId;
}

// Crea la llave de fase previa (ida + vuelta) de qualifierClubId contra un
// rival nuevo.
async function createPreviaTie(db, seasonYear, competition, qualifierClubId, baseLevel) {
  const rivalId = await generateForeignClub(db, { baseLevel, seasonYear });
  const insert = db.prepare(
    `INSERT INTO conmebol_matches (season_year, competition, qualifier_club_id, stage, round_order, tie_slot, leg, home_club_id, away_club_id)
     VALUES (?, ?, ?, 'previa', ?, 0, ?, ?, ?)`
  );
  await insert.run(seasonYear, competition, qualifierClubId, STAGE_ORDER.previa, 1, qualifierClubId, rivalId);
  await insert.run(seasonYear, competition, qualifierClubId, STAGE_ORDER.previa, 2, rivalId, qualifierClubId);
}

// Crea el grupo de 4 (qualifierClubId + 3 rivales nuevos), todos contra todos
// a partido unico - 6 partidos, igual que una liguilla chica.
async function createGroupStage(db, seasonYear, competition, qualifierClubId, baseLevel) {
  const rivalIds = [];
  for (let i = 0; i < 3; i++) rivalIds.push(await generateForeignClub(db, { baseLevel, seasonYear }));
  const groupClubs = shuffle([qualifierClubId, ...rivalIds]);
  // generateRoundRobin (fixtures.js) devuelve ida Y vuelta (liga domestica); la
  // fase de grupos de Conmebol aqui es a partido unico, asi que se descarta la
  // segunda mitad (la vuelta) y se queda solo con los 6 cruces de la ida.
  const allRounds = generateRoundRobin(groupClubs);
  const rounds = allRounds.slice(0, allRounds.length / 2);

  const insert = db.prepare(
    `INSERT INTO conmebol_matches (season_year, competition, qualifier_club_id, stage, round_order, home_club_id, away_club_id)
     VALUES (?, ?, ?, 'grupo', ?, ?, ?)`
  );
  for (const round of rounds) {
    for (const [home, away] of round) {
      await insert.run(seasonYear, competition, qualifierClubId, STAGE_ORDER.grupo, home, away);
    }
  }
}

// Crea la siguiente ronda de nocaut: ida+vuelta contra un rival nuevo, salvo
// la final, que es partido unico contra un rival nuevo a sede neutral.
async function createKnockoutRound(db, seasonYear, competition, qualifierClubId, stage, baseLevel) {
  const roundOrder = STAGE_ORDER[stage];
  const rivalId = await generateForeignClub(db, { baseLevel, seasonYear });

  if (stage === 'final') {
    await db
      .prepare(
        `INSERT INTO conmebol_matches (season_year, competition, qualifier_club_id, stage, round_order, home_club_id, away_club_id)
         VALUES (?, ?, ?, 'final', ?, ?, ?)`
      )
      .run(seasonYear, competition, qualifierClubId, roundOrder, qualifierClubId, rivalId);
    return;
  }

  const insert = db.prepare(
    `INSERT INTO conmebol_matches (season_year, competition, qualifier_club_id, stage, round_order, tie_slot, leg, home_club_id, away_club_id)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`
  );
  await insert.run(seasonYear, competition, qualifierClubId, stage, roundOrder, 1, qualifierClubId, rivalId);
  await insert.run(seasonYear, competition, qualifierClubId, stage, roundOrder, 2, rivalId, qualifierClubId);
}

// Llamada una vez por clasificacion (ver international.js): por cada cupo
// chileno de la temporada anterior, arma la fase previa (si corresponde) o
// directamente el grupo de 4. Idempotente.
async function ensureConmebolBracket(db, seasonYear) {
  const qualRows = await db
    .prepare('SELECT * FROM international_qualifications WHERE season_year = ?')
    .all(seasonYear - 1);

  for (const q of qualRows) {
    const existing = await db
      .prepare('SELECT COUNT(*) as c FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ?')
      .get(seasonYear, q.competition, q.club_id);
    if (existing.c > 0) continue;

    const baseLevel = BASE_LEVEL[q.competition];
    if (q.stage === 'Fase previa') {
      await createPreviaTie(db, seasonYear, q.competition, q.club_id, baseLevel);
    } else {
      await createGroupStage(db, seasonYear, q.competition, q.club_id, baseLevel);
    }
  }
}

// Reaccion de la dirigencia cuando el club del usuario queda eliminado (o,
// con deltas positivos, cuando sale campeon) - mismo primitivo generico que
// usan copa.js/copa-liga.js, sin wrapper nuevo.
async function applyConmebolResultHit(db, seasonYear, { clubId, reason, confidenceDelta, reputationDelta }) {
  try {
    const { getCareer, applyReputationHit } = require('./board');
    const career = await getCareer(db);
    if (!career || career.status !== 'activo' || career.club_id == null) return;
    if (career.club_id !== clubId) return;
    await applyReputationHit(db, seasonYear, { confidenceDelta, reputationDelta, reason });
  } catch (err) {
    console.error('applyConmebolResultHit fallo:', err);
  }
}

// Resuelve el ganador de una llave ida/vuelta por marcador global; si hay
// igualdad agregada, penales (igual patron que copa-liga.js's
// resolveSemifinalTie). No persiste winner_club_id en las patas individuales
// (igual que copa-liga.js): el agregado se recalcula cada vez que se
// necesita, solo decided_by_penalties queda grabado en la vuelta si aplico.
async function resolveTwoLeggedTie(db, legs) {
  const [leg1, leg2] = legs;
  const teamA = leg1.home_club_id;
  const teamB = leg1.away_club_id;
  const aggA = leg1.home_goals + leg2.away_goals;
  const aggB = leg1.away_goals + leg2.home_goals;

  let winnerClubId;
  let decidedByPenalties = 0;
  if (aggA !== aggB) {
    winnerClubId = aggA > aggB ? teamA : teamB;
  } else {
    decidedByPenalties = 1;
    const side = decidePenalties(50, 50); // sin ventaja deportiva adicional en el agregado
    winnerClubId = side === 'home' ? teamA : teamB;
  }

  if (decidedByPenalties) {
    await db.prepare('UPDATE conmebol_matches SET decided_by_penalties = 1 WHERE id = ?').run(leg2.id);
  }

  const loserClubId = winnerClubId === teamA ? teamB : teamA;
  return { winnerClubId, loserClubId, aggA, aggB, decidedByPenalties };
}

function computeStandingsFromMatches(matches, withNames) {
  const table = new Map();
  const ensure = (clubId, nameField, crestField, countryField, row) => {
    if (table.has(clubId)) return;
    table.set(clubId, {
      club_id: clubId,
      name: withNames ? row[nameField] : null,
      crest_url: withNames ? row[crestField] : null,
      country: withNames ? row[countryField] : null,
      pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, dif: 0, pts: 0,
    });
  };
  for (const m of matches) {
    ensure(m.home_club_id, 'home_name', 'home_crest', 'home_country', m);
    ensure(m.away_club_id, 'away_name', 'away_crest', 'away_country', m);
  }
  for (const m of matches) {
    if (!m.played) continue;
    const home = table.get(m.home_club_id);
    const away = table.get(m.away_club_id);
    home.pj++; away.pj++;
    home.gf += m.home_goals; home.gc += m.away_goals;
    away.gf += m.away_goals; away.gc += m.home_goals;
    if (m.home_goals > m.away_goals) { home.g++; home.pts += 3; away.p++; }
    else if (m.home_goals < m.away_goals) { away.g++; away.pts += 3; home.p++; }
    else { home.e++; away.e++; home.pts++; away.pts++; }
  }
  const rows = [...table.values()];
  for (const r of rows) r.dif = r.gf - r.gc;
  rows.sort((a, b) => b.pts - a.pts || b.dif - a.dif || b.gf - a.gf);
  return rows;
}

async function isGroupStageComplete(db, seasonYear, competition, qualifierClubId) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) as c FROM conmebol_matches
       WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = 'grupo' AND played = 0`
    )
    .get(seasonYear, competition, qualifierClubId);
  return row.c === 0;
}

async function maybeResolvePreviaStage(db, seasonYear, competition, qualifierClubId) {
  const existingNext = await db
    .prepare(
      `SELECT COUNT(*) as c FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = 'grupo'`
    )
    .get(seasonYear, competition, qualifierClubId);
  if (existingNext.c > 0) return; // ya se avanzo (idempotente)

  const legs = await db
    .prepare(
      `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = 'previa' ORDER BY leg`
    )
    .all(seasonYear, competition, qualifierClubId);
  if (legs.length < 2 || legs.some((l) => !l.played)) return;

  const tie = await resolveTwoLeggedTie(db, legs);
  if (tie.winnerClubId === qualifierClubId) {
    await createGroupStage(db, seasonYear, competition, qualifierClubId, BASE_LEVEL[competition]);
  } else {
    await applyConmebolResultHit(db, seasonYear, {
      clubId: qualifierClubId,
      reason: `Eliminado de la fase previa de la Copa ${competition}`,
      confidenceDelta: -6,
      reputationDelta: -4,
    });
  }
}

async function maybeResolveGroupStage(db, seasonYear, competition, qualifierClubId) {
  const firstKo = KO_STAGES[competition][0];
  const existingNext = await db
    .prepare(
      `SELECT COUNT(*) as c FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = ?`
    )
    .get(seasonYear, competition, qualifierClubId, firstKo);
  if (existingNext.c > 0) return;

  if (!(await isGroupStageComplete(db, seasonYear, competition, qualifierClubId))) return;

  const matches = await db
    .prepare(
      `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = 'grupo'`
    )
    .all(seasonYear, competition, qualifierClubId);
  const standings = computeStandingsFromMatches(matches, false);
  const top2 = standings.slice(0, 2).map((s) => s.club_id);

  if (top2.includes(qualifierClubId)) {
    await createKnockoutRound(db, seasonYear, competition, qualifierClubId, firstKo, BASE_LEVEL[competition]);
  } else {
    await applyConmebolResultHit(db, seasonYear, {
      clubId: qualifierClubId,
      reason: `Eliminado de la fase de grupos de la Copa ${competition}`,
      confidenceDelta: -8,
      reputationDelta: -5,
    });
  }
}

async function maybeResolveKnockoutStage(db, seasonYear, competition, qualifierClubId, stage) {
  const koStages = KO_STAGES[competition];
  const idx = koStages.indexOf(stage);
  if (idx === -1) return;

  if (stage === 'final') {
    const final = await db
      .prepare(
        `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = 'final'`
      )
      .get(seasonYear, competition, qualifierClubId);
    if (!final || !final.played) return;

    if (final.winner_club_id === qualifierClubId) {
      await db
        .prepare('INSERT INTO club_titles (club_id, season_year, title_name) VALUES (?, ?, ?)')
        .run(qualifierClubId, seasonYear, `Campeón Copa ${competition}`);
      await applyConmebolResultHit(db, seasonYear, {
        clubId: qualifierClubId,
        reason: `Campeón de la Copa ${competition}`,
        confidenceDelta: 10,
        reputationDelta: 8,
      });
    } else {
      // Perder una final ya es una gran campaña: el golpe es minimo (incluso
      // puede ser positivo en reputacion por haber llegado tan lejos).
      await applyConmebolResultHit(db, seasonYear, {
        clubId: qualifierClubId,
        reason: `Perdió la final de la Copa ${competition}`,
        confidenceDelta: -1,
        reputationDelta: 2,
      });
    }
    return;
  }

  const nextStage = koStages[idx + 1];
  const existingNext = await db
    .prepare(
      `SELECT COUNT(*) as c FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = ?`
    )
    .get(seasonYear, competition, qualifierClubId, nextStage);
  if (existingNext.c > 0) return;

  const legs = await db
    .prepare(
      `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND stage = ? ORDER BY leg`
    )
    .all(seasonYear, competition, qualifierClubId, stage);
  if (legs.length < 2 || legs.some((l) => !l.played)) return;

  const tie = await resolveTwoLeggedTie(db, legs);
  if (tie.winnerClubId === qualifierClubId) {
    await createKnockoutRound(db, seasonYear, competition, qualifierClubId, nextStage, BASE_LEVEL[competition]);
  } else {
    const roundIdx = idx; // profundidad alcanzada (0 = primera ronda de nocaut)
    await applyConmebolResultHit(db, seasonYear, {
      clubId: qualifierClubId,
      reason: `Eliminado de la Copa ${competition} en ${stage}`,
      confidenceDelta: -Math.max(2, Math.round(10 - roundIdx * 2.5)),
      reputationDelta: -Math.max(1, Math.round(6 - roundIdx * 1.5)),
    });
  }
}

// Si la etapa del partido recien jugado ya esta completa, arma la siguiente
// (o aplica el golpe/premio de reputacion si qualifierClubId quedo afuera o
// salio campeon). Idempotente - mismo rol que advanceBracketIfRoundComplete
// en copa.js / advanceBracketIfStageComplete en copa-liga.js. Se llama tanto
// desde playConmebolMatch (motor rapido) como desde live-match.js cuando el
// usuario termina su partido en vivo.
async function advanceBracketIfStageComplete(db, seasonYear, match) {
  const { competition, qualifier_club_id: qualifierClubId, stage } = match;
  if (stage === 'previa') {
    await maybeResolvePreviaStage(db, seasonYear, competition, qualifierClubId);
  } else if (stage === 'grupo') {
    await maybeResolveGroupStage(db, seasonYear, competition, qualifierClubId);
  } else {
    await maybeResolveKnockoutStage(db, seasonYear, competition, qualifierClubId, stage);
  }
}

// Motor rapido (AI vs AI, o rival-vs-rival dentro de un grupo): calca
// playCopaMatch/playCopaLigaMatch. allowPenalties solo aplica a patas de
// vuelta de nocaut (resueltas por resolveTwoLeggedTie, no aqui) y a la final.
async function playConmebolMatch(db, seasonYear, match, { allowPenalties } = {}) {
  const homePlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(match.home_club_id);
  const awayPlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(match.away_club_id);

  const result = await simulateMatch(homePlayers, awayPlayers, {
    db,
    seasonYear,
    homeClubId: match.home_club_id,
    awayClubId: match.away_club_id,
  });

  let winnerClubId = null;
  let decidedByPenalties = 0;
  if (allowPenalties) {
    if (result.homeGoals !== result.awayGoals) {
      winnerClubId = result.homeGoals > result.awayGoals ? match.home_club_id : match.away_club_id;
    } else {
      decidedByPenalties = 1;
      const side = decidePenalties(result.homeStrength, result.awayStrength);
      winnerClubId = side === 'home' ? match.home_club_id : match.away_club_id;
    }
  } else if (match.stage === 'grupo') {
    if (result.homeGoals !== result.awayGoals) {
      winnerClubId = result.homeGoals > result.awayGoals ? match.home_club_id : match.away_club_id;
    }
  }

  await db
    .prepare(
      `UPDATE conmebol_matches SET home_goals = ?, away_goals = ?, played = 1, decided_by_penalties = ?, winner_club_id = ? WHERE id = ?`
    )
    .run(result.homeGoals, result.awayGoals, decidedByPenalties, winnerClubId, match.id);

  const progressHomeGoals = decidedByPenalties ? (winnerClubId === match.home_club_id ? 1 : 0) : result.homeGoals;
  const progressAwayGoals = decidedByPenalties ? (winnerClubId === match.away_club_id ? 1 : 0) : result.awayGoals;
  await recordMatchStats(db, seasonYear, match.home_club_id, match.away_club_id, {
    homeGoals: progressHomeGoals,
    awayGoals: progressAwayGoals,
    homeLineup: result.homeLineup,
    awayLineup: result.awayLineup,
    events: result.events,
  });

  const updatedMatch = { ...match, home_goals: result.homeGoals, away_goals: result.awayGoals, played: 1, winner_club_id: winnerClubId, decided_by_penalties: decidedByPenalties };
  await advanceBracketIfStageComplete(db, seasonYear, updatedMatch);

  return updatedMatch;
}

async function getGroupStandings(db, seasonYear, competition, qualifierClubId) {
  const matches = await db
    .prepare(
      `SELECT gm.*, hc.name as home_name, hc.crest_url as home_crest, hc.country as home_country,
              ac.name as away_name, ac.crest_url as away_crest, ac.country as away_country
       FROM conmebol_matches gm
       LEFT JOIN clubs hc ON hc.id = gm.home_club_id
       LEFT JOIN clubs ac ON ac.id = gm.away_club_id
       WHERE gm.season_year = ? AND gm.competition = ? AND gm.qualifier_club_id = ? AND gm.stage = 'grupo'
       ORDER BY gm.id`
    )
    .all(seasonYear, competition, qualifierClubId);
  if (!matches.length) return { matches: [], standings: [] };
  return { matches, standings: computeStandingsFromMatches(matches, true) };
}

async function getBracket(db, seasonYear, competition, qualifierClubId) {
  const rows = await db
    .prepare(
      `SELECT cm.*, hc.name as home_name, hc.crest_url as home_crest, hc.country as home_country,
              ac.name as away_name, ac.crest_url as away_crest, ac.country as away_country
       FROM conmebol_matches cm
       LEFT JOIN clubs hc ON hc.id = cm.home_club_id
       LEFT JOIN clubs ac ON ac.id = cm.away_club_id
       WHERE cm.season_year = ? AND cm.competition = ? AND cm.qualifier_club_id = ?
       ORDER BY cm.round_order, cm.tie_slot, cm.leg, cm.id`
    )
    .all(seasonYear, competition, qualifierClubId);

  const stages = [];
  for (const row of rows) {
    let entry = stages.find((s) => s.stage === row.stage);
    if (!entry) {
      entry = { stage: row.stage, round_order: row.round_order, matches: [] };
      stages.push(entry);
    }
    entry.matches.push(row);
  }
  stages.sort((a, b) => a.round_order - b.round_order);
  return stages;
}

async function getQualifierClubIds(db, seasonYear, competition) {
  const rows = await db
    .prepare('SELECT DISTINCT qualifier_club_id FROM conmebol_matches WHERE season_year = ? AND competition = ?')
    .all(seasonYear, competition);
  return rows.map((r) => r.qualifier_club_id);
}

// Juega el siguiente partido pendiente de la llave de qualifierClubId (uno
// por llamada, igual idea que simulateNextSemifinalLeg en copa-liga.js).
async function simulateNextPendingMatch(db, seasonYear, competition, qualifierClubId) {
  const next = await db
    .prepare(
      `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND qualifier_club_id = ? AND played = 0
       ORDER BY round_order, tie_slot, leg LIMIT 1`
    )
    .get(seasonYear, competition, qualifierClubId);
  if (!next) return null;
  return playConmebolMatch(db, seasonYear, next, { allowPenalties: next.stage === 'final' });
}

// Avanza todos los cruces pendientes de competition EXCEPTO los que
// involucran a excludeClubId (el club del usuario, que juega su partido en
// vivo por separado) - igual idea que excludeClubId en simulateGroupRound
// (copa-liga.js).
async function simulateRemainingConmebol(db, seasonYear, competition, { deadline, excludeClubId } = {}) {
  const results = [];
  let guard = 0;
  while (guard < 300) {
    const next = excludeClubId != null
      ? await db
          .prepare(
            `SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND played = 0
             AND home_club_id != ? AND away_club_id != ?
             ORDER BY round_order, id LIMIT 1`
          )
          .get(seasonYear, competition, excludeClubId, excludeClubId)
      : await db
          .prepare(`SELECT * FROM conmebol_matches WHERE season_year = ? AND competition = ? AND played = 0 ORDER BY round_order, id LIMIT 1`)
          .get(seasonYear, competition);
    if (!next) break;
    results.push(await playConmebolMatch(db, seasonYear, next, { allowPenalties: next.stage === 'final' }));
    guard++;
    if (deadline && Date.now() >= deadline) break;
  }
  return results;
}

module.exports = {
  KO_STAGES,
  BASE_LEVEL,
  STAGE_ORDER,
  generateForeignClub,
  ensureConmebolBracket,
  playConmebolMatch,
  advanceBracketIfStageComplete,
  getGroupStandings,
  getBracket,
  getQualifierClubIds,
  simulateNextPendingMatch,
  simulateRemainingConmebol,
};
