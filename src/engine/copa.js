// Copa Chile: eliminacion directa con los 32 clubes de Primera A y B,
// sorteada al inicio de temporada. Empates se definen por penales.
const { simulateMatch, decidePenalties, teamStrength, pickLineup } = require('./match');
const { recordMatchStats } = require('./finalize-match');
const { tickInjuriesOneWeek } = require('./injuries');

const ROUND_NAMES = ['Fase 1', 'Octavos de final', 'Cuartos de final', 'Semifinal', 'Final'];

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function generateCopaDraw(db, seasonYear) {
  const existingRow = await db.prepare('SELECT COUNT(*) as c FROM copa_matches WHERE season_year = ?').get(seasonYear);
  if (existingRow.c > 0) return;

  const clubRows = await db.prepare('SELECT id FROM clubs WHERE active = 1').all();
  const clubs = shuffle(clubRows.map((c) => c.id));
  const sql = `INSERT INTO copa_matches (season_year, round_name, round_order, slot, home_club_id, away_club_id)
     VALUES (?, ?, 0, ?, ?, ?)`;
  const stmts = [];
  for (let i = 0; i < clubs.length / 2; i++) {
    stmts.push({ sql, args: [seasonYear, ROUND_NAMES[0], i, clubs[i * 2], clubs[i * 2 + 1]] });
  }
  if (stmts.length) await db.batch(stmts);
}

async function getBracket(db, seasonYear) {
  const rows = await db
    .prepare(
      `SELECT cm.*, hc.name as home_name, hc.crest_url as home_crest, ac.name as away_name, ac.crest_url as away_crest,
              wc.name as winner_name
       FROM copa_matches cm
       LEFT JOIN clubs hc ON hc.id = cm.home_club_id
       LEFT JOIN clubs ac ON ac.id = cm.away_club_id
       LEFT JOIN clubs wc ON wc.id = cm.winner_club_id
       WHERE cm.season_year = ?
       ORDER BY cm.round_order, cm.slot`
    )
    .all(seasonYear);

  const rounds = [];
  for (const row of rows) {
    if (!rounds[row.round_order]) rounds[row.round_order] = { round_name: row.round_name, matches: [] };
    rounds[row.round_order].matches.push(row);
  }
  return rounds.filter(Boolean);
}

async function isCopaComplete(db, seasonYear) {
  const row = await db
    .prepare('SELECT round_name FROM copa_matches WHERE season_year = ? ORDER BY round_order DESC LIMIT 1')
    .get(seasonYear);
  if (!row) return false;
  if (row.round_name !== ROUND_NAMES[ROUND_NAMES.length - 1]) return false;
  const pendingRow = await db
    .prepare('SELECT COUNT(*) as c FROM copa_matches WHERE season_year = ? AND played = 0')
    .get(seasonYear);
  return pendingRow.c === 0;
}

async function playCopaMatch(db, seasonYear, match) {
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
  let winnerClubId;
  let decidedByPenalties = 0;

  if (result.homeGoals !== result.awayGoals) {
    winnerClubId = result.homeGoals > result.awayGoals ? match.home_club_id : match.away_club_id;
  } else {
    decidedByPenalties = 1;
    const side = decidePenalties(result.homeStrength, result.awayStrength);
    winnerClubId = side === 'home' ? match.home_club_id : match.away_club_id;
  }

  await db
    .prepare(
      `UPDATE copa_matches SET home_goals = ?, away_goals = ?, played = 1, decided_by_penalties = ?, winner_club_id = ? WHERE id = ?`
    )
    .run(result.homeGoals, result.awayGoals, decidedByPenalties, winnerClubId, match.id);

  // Para la progresion de rating, un triunfo en penales cuenta como victoria/derrota
  // (aunque el marcador oficial registrado en la base de datos quede empatado).
  const progressHomeGoals = decidedByPenalties ? (winnerClubId === match.home_club_id ? 1 : 0) : result.homeGoals;
  const progressAwayGoals = decidedByPenalties ? (winnerClubId === match.away_club_id ? 1 : 0) : result.awayGoals;

  await recordMatchStats(db, seasonYear, match.home_club_id, match.away_club_id, {
    homeGoals: progressHomeGoals,
    awayGoals: progressAwayGoals,
    homeLineup: result.homeLineup,
    awayLineup: result.awayLineup,
    events: result.events,
  });

  await applyCopaEliminationHit(db, seasonYear, match, winnerClubId);
  await advanceBracketIfRoundComplete(db, seasonYear, match.round_order);

  return { ...match, home_goals: result.homeGoals, away_goals: result.awayGoals, played: 1, winner_club_id: winnerClubId, decided_by_penalties: decidedByPenalties };
}

// Si la ronda roundOrder ya tiene todos sus partidos jugados y la siguiente
// ronda todavia no se armo, genera su cruce de inmediato. Antes esto solo
// pasaba al apretar a mano "Simular siguiente ronda" en la pantalla de la
// Copa: si esa ronda ya habia quedado completa de pasada (p.ej. el ultimo
// partido que faltaba era el propio del usuario, jugado en vivo), el cuadro
// se quedaba una ronda entera sin avanzar hasta que alguien entrara ahi y
// apretara el boton solo para esto. Se llama desde playCopaMatch y desde el
// partido en vivo (live-match.js) cada vez que se termina de jugar un
// partido de Copa Chile, asi el cuadro se arma solo.
async function advanceBracketIfRoundComplete(db, seasonYear, roundOrder) {
  const nextRoundOrder = roundOrder + 1;
  if (!ROUND_NAMES[nextRoundOrder]) return false;

  const pending = await db
    .prepare('SELECT COUNT(*) as c FROM copa_matches WHERE season_year = ? AND round_order = ? AND played = 0')
    .get(seasonYear, roundOrder);
  if (pending.c > 0) return false;

  const existingNext = await db
    .prepare('SELECT COUNT(*) as c FROM copa_matches WHERE season_year = ? AND round_order = ?')
    .get(seasonYear, nextRoundOrder);
  if (existingNext.c > 0) return false;

  const allRoundMatches = await db
    .prepare('SELECT * FROM copa_matches WHERE season_year = ? AND round_order = ? ORDER BY slot')
    .all(seasonYear, roundOrder);
  const winners = allRoundMatches.map((m) => m.winner_club_id);
  const insert = db.prepare(
    `INSERT INTO copa_matches (season_year, round_name, round_order, slot, home_club_id, away_club_id) VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (let i = 0; i < winners.length / 2; i++) {
    await insert.run(seasonYear, ROUND_NAMES[nextRoundOrder], nextRoundOrder, i, winners[i * 2], winners[i * 2 + 1]);
  }
  return true;
}

// Si el club que dirige el usuario acaba de quedar eliminado (es eliminacion
// directa: perder significa quedar afuera ahi mismo), la dirigencia reacciona
// al toque, sin esperar al cierre de temporada - no hace falta esperar a
// reviewSeason para que la eliminacion pese. Caerse temprano (Fase 1) pesa
// mucho mas que una buena campaña que termina perdiendo una semifinal o la
// final (ahi casi no duele, llegar lejos ya es un buen resultado).
async function applyCopaEliminationHit(db, seasonYear, match, winnerClubId) {
  const loserClubId = winnerClubId === match.home_club_id ? match.away_club_id : match.home_club_id;
  try {
    const { getCareer, applyReputationHit } = require('./board');
    const career = await getCareer(db);
    if (!career || career.status !== 'activo' || career.club_id == null) return;
    if (career.club_id !== loserClubId) return;

    const roundIdx = Math.max(0, ROUND_NAMES.indexOf(match.round_name));
    const confidenceDelta = -Math.max(2, Math.round(10 - roundIdx * 2.5));
    const reputationDelta = -Math.max(1, Math.round(6 - roundIdx * 1.5));

    await applyReputationHit(db, seasonYear, {
      confidenceDelta,
      reputationDelta,
      reason: `Eliminado de la Copa Chile en ${match.round_name}`,
    });
  } catch (err) {
    console.error('applyCopaEliminationHit fallo:', err);
  }
}

// deadline: ver el comentario en simulateJornada (league.js) sobre por que
// hace falta cortar a mitad de ronda, no solo entre rondas: la Fase 1 de
// Copa Chile puede tener hasta 16 partidos en un solo llamado. Si se corta
// a mitad de ronda, NO se arma la siguiente (necesita el winner_club_id de
// TODOS los partidos de la ronda actual) - el proximo llamado retoma los
// partidos que falten de esta misma ronda primero.
async function simulateNextCopaRound(db, seasonYear, { deadline } = {}) {
  // No se busca la ronda con partidos pendientes (round_order del primer
  // partido sin jugar): "simulateRestOfRound" en match-api.js adelanta con el
  // motor rapido TODOS los partidos de la ronda del usuario en el momento en
  // que el ve el suyo en vivo, asi que puede no quedar ningun partido
  // pendiente aunque la siguiente ronda todavia no se haya armado. Por eso se
  // usa la ultima ronda que ya existe en el cuadro, jugando lo que falte (si
  // falta algo) y armando la siguiente ronda si la actual ya esta completa y
  // la siguiente todavia no se genero - sin eso el boton "Simular siguiente
  // ronda" no tenia nada pendiente que jugar y se quedaba sin avanzar nunca.
  const latest = await db
    .prepare('SELECT round_order, round_name FROM copa_matches WHERE season_year = ? ORDER BY round_order DESC LIMIT 1')
    .get(seasonYear);
  if (!latest) return null;
  const roundOrder = latest.round_order;

  const roundMatches = await db
    .prepare('SELECT * FROM copa_matches WHERE season_year = ? AND round_order = ? AND played = 0 ORDER BY slot')
    .all(seasonYear, roundOrder);
  const results = [];
  let advanced = false;

  let cutShort = false;
  const tx = await db.transaction('write');
  try {
    for (const m of roundMatches) {
      results.push(await playCopaMatch(tx, seasonYear, m));
      if (deadline && Date.now() >= deadline) {
        cutShort = true;
        break;
      }
    }

    const nextRoundOrder = roundOrder + 1;
    if (!cutShort && ROUND_NAMES[nextRoundOrder]) {
      const existingNext = await tx
        .prepare('SELECT COUNT(*) as c FROM copa_matches WHERE season_year = ? AND round_order = ?')
        .get(seasonYear, nextRoundOrder);
      if (existingNext.c === 0) {
        // Los ganadores de la ronda tienen que salir de TODOS sus partidos, no
        // solo de los que se acaban de jugar en este llamado: si el usuario ya
        // jugo el suyo antes en vivo (live-match.js), quedaba con played=1 y
        // afuera de "results" (que solo tiene los recien jugados aqui), y su
        // club se caia del cuadro aunque hubiera ganado - la Copa Chile nunca le
        // avanzaba mas alla de la primera ronda.
        const allRoundMatches = await tx
          .prepare('SELECT * FROM copa_matches WHERE season_year = ? AND round_order = ? ORDER BY slot')
          .all(seasonYear, roundOrder);
        const winners = allRoundMatches.map((m) => m.winner_club_id);
        const insert = tx.prepare(
          `INSERT INTO copa_matches (season_year, round_name, round_order, slot, home_club_id, away_club_id) VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (let i = 0; i < winners.length / 2; i++) {
          await insert.run(seasonYear, ROUND_NAMES[nextRoundOrder], nextRoundOrder, i, winners[i * 2], winners[i * 2 + 1]);
        }
        advanced = true;
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  if (!results.length && !advanced) return null;
  if (results.length) await tickInjuriesOneWeek(db, seasonYear);
  return { round_name: latest.round_name, matches: results };
}

// deadline: ver el comentario equivalente en league.js simulateRemainingLeague.
async function simulateRemainingCopa(db, seasonYear, { deadline } = {}) {
  const rounds = [];
  let round;
  while ((round = await simulateNextCopaRound(db, seasonYear, { deadline }))) {
    rounds.push(round);
    if (deadline && Date.now() >= deadline) break;
  }
  return rounds;
}

async function getCopaChampion(db, seasonYear) {
  const final = await db
    .prepare("SELECT * FROM copa_matches WHERE season_year = ? AND round_name = ? AND played = 1")
    .get(seasonYear, ROUND_NAMES[ROUND_NAMES.length - 1]);
  if (!final) return null;
  const club = await db.prepare('SELECT name FROM clubs WHERE id = ?').get(final.winner_club_id);
  return club ? club.name : null;
}

module.exports = {
  ROUND_NAMES,
  generateCopaDraw,
  advanceBracketIfRoundComplete,
  getBracket,
  isCopaComplete,
  simulateNextCopaRound,
  simulateRemainingCopa,
  playCopaMatch,
  getCopaChampion,
};
