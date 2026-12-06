// Copa de la Liga: 4 grupos de 4 equipos de Primera A (todos contra todos,
// ida y vuelta), los 4 campeones de grupo pasan a semifinales ida y vuelta,
// y los 2 ganadores juegan una final a partido unico en sede neutral. El
// campeon obtiene el cupo Chile 3 de Copa Libertadores (fase previa); si el
// campeon ya esta clasificado por otra via, el cupo pasa al subcampeon.
const { generateRoundRobin } = require('./fixtures');
const { simulateMatch, decidePenalties } = require('./match');
const { recordMatchStats } = require('./finalize-match');
const { tickInjuriesOneWeek } = require('./injuries');

const GROUP_NAMES = ['A', 'B', 'C', 'D'];

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function ensureCopaLigaDraw(db, seasonYear) {
  const existingRow = await db.prepare('SELECT COUNT(*) as c FROM copa_liga_groups WHERE season_year = ?').get(seasonYear);
  if (existingRow.c > 0) return;

  const clubRows = await db.prepare("SELECT id FROM clubs WHERE division = 'Primera A' AND active = 1").all();
  const clubs = shuffle(clubRows.map((c) => c.id));
  if (clubs.length < GROUP_NAMES.length * 2) return; // no hay suficientes equipos (caso degenerado)

  const groupSql = 'INSERT INTO copa_liga_groups (season_year, group_name, club_id) VALUES (?, ?, ?)';
  const matchSql = `INSERT INTO copa_liga_matches (season_year, stage, group_name, home_club_id, away_club_id) VALUES (?, 'grupos', ?, ?, ?)`;

  const stmts = [];
  const perGroup = Math.floor(clubs.length / GROUP_NAMES.length);
  for (let gi = 0; gi < GROUP_NAMES.length; gi++) {
    const groupName = GROUP_NAMES[gi];
    const groupClubs = clubs.slice(gi * perGroup, gi * perGroup + perGroup);
    for (const clubId of groupClubs) stmts.push({ sql: groupSql, args: [seasonYear, groupName, clubId] });

    const rounds = generateRoundRobin(groupClubs);
    for (const round of rounds) {
      for (const [home, away] of round) stmts.push({ sql: matchSql, args: [seasonYear, groupName, home, away] });
    }
  }
  if (stmts.length) await db.batch(stmts);
}

async function getGroupClubs(db, seasonYear, groupName) {
  return db
    .prepare(
      `SELECT c.id as club_id, c.name, c.crest_url
       FROM copa_liga_groups g JOIN clubs c ON c.id = g.club_id
       WHERE g.season_year = ? AND g.group_name = ?`
    )
    .all(seasonYear, groupName);
}

function computeGroupStandings(clubs, playedMatches) {
  const table = new Map(
    clubs.map((c) => [c.club_id, { club_id: c.club_id, name: c.name, crest_url: c.crest_url, pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, dif: 0, pts: 0 }])
  );

  for (const m of playedMatches) {
    const home = table.get(m.home_club_id);
    const away = table.get(m.away_club_id);
    if (!home || !away) continue;
    home.pj++; away.pj++;
    home.gf += m.home_goals; home.gc += m.away_goals;
    away.gf += m.away_goals; away.gc += m.home_goals;
    if (m.home_goals > m.away_goals) { home.g++; home.pts += 3; away.p++; }
    else if (m.home_goals < m.away_goals) { away.g++; away.pts += 3; home.p++; }
    else { home.e++; away.e++; home.pts++; away.pts++; }
  }

  const rows = [...table.values()];
  for (const r of rows) r.dif = r.gf - r.gc;
  rows.sort((a, b) => b.pts - a.pts || b.dif - a.dif || b.gf - a.gf || a.name.localeCompare(b.name));
  return rows;
}

async function getGroupStandings(db, seasonYear, groupName) {
  const clubs = await getGroupClubs(db, seasonYear, groupName);
  const played = await db
    .prepare(
      `SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'grupos' AND group_name = ? AND played = 1`
    )
    .all(seasonYear, groupName);
  return computeGroupStandings(clubs, played);
}

// Trae clubes, partidos y tabla de los 4 grupos en 2 consultas (una con
// IN implicito via JOIN sin filtro de grupo, otra igual para los partidos) en
// vez de 3 round-trips awaiteados por grupo (clubes + tabla + partidos x4 =
// 12 round-trips contra Turso solo para abrir la pantalla de Copa de la Liga).
async function getAllGroupsOverview(db, seasonYear) {
  const allClubs = await db
    .prepare(
      `SELECT g.group_name, c.id as club_id, c.name, c.crest_url
       FROM copa_liga_groups g JOIN clubs c ON c.id = g.club_id
       WHERE g.season_year = ?
       ORDER BY g.group_name`
    )
    .all(seasonYear);

  const allMatches = await db
    .prepare(
      `SELECT gm.*, hc.name as home_name, hc.crest_url as home_crest, hc.short_name as home_short,
              ac.name as away_name, ac.crest_url as away_crest, ac.short_name as away_short
       FROM copa_liga_matches gm
       LEFT JOIN clubs hc ON hc.id = gm.home_club_id
       LEFT JOIN clubs ac ON ac.id = gm.away_club_id
       WHERE gm.season_year = ? AND gm.stage = 'grupos'
       ORDER BY gm.group_name, gm.id`
    )
    .all(seasonYear);

  const clubsByGroup = new Map();
  for (const { group_name, ...club } of allClubs) {
    if (!clubsByGroup.has(group_name)) clubsByGroup.set(group_name, []);
    clubsByGroup.get(group_name).push(club);
  }
  const matchesByGroup = new Map();
  for (const m of allMatches) {
    if (!matchesByGroup.has(m.group_name)) matchesByGroup.set(m.group_name, []);
    matchesByGroup.get(m.group_name).push(m);
  }

  const groups = [];
  for (const name of GROUP_NAMES) {
    const clubs = clubsByGroup.get(name) || [];
    if (!clubs.length) continue;
    const matches = matchesByGroup.get(name) || [];
    const standings = computeGroupStandings(clubs, matches.filter((m) => m.played === 1));
    groups.push({ name, clubs, standings, matches });
  }
  return groups;
}

async function isGroupStageComplete(db, seasonYear) {
  const row = await db
    .prepare(`SELECT COUNT(*) as c FROM copa_liga_matches WHERE season_year = ? AND stage = 'grupos' AND played = 0`)
    .get(seasonYear);
  return row.c === 0;
}

async function playCopaLigaMatch(db, seasonYear, match, { allowPenalties }) {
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
  }

  await db
    .prepare(
      `UPDATE copa_liga_matches SET home_goals = ?, away_goals = ?, played = 1, decided_by_penalties = ?, winner_club_id = ? WHERE id = ?`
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

  await advanceBracketIfStageComplete(db, seasonYear, match.stage);

  return { ...match, home_goals: result.homeGoals, away_goals: result.awayGoals, played: 1, winner_club_id: winnerClubId, decided_by_penalties: decidedByPenalties };
}

// Igual idea que advanceBracketIfRoundComplete en copa.js: ensureSemifinals y
// ensureFinal ya eran idempotentes, pero antes solo se llamaban desde el paso
// manual del boton "Simular siguiente etapa" (advanceCopaLiga). Si el ultimo
// partido pendiente de grupos o de semifinal era el propio del usuario
// (jugado en vivo, que no pasa por advanceCopaLiga), el cuadro se quedaba
// completo pero sin armar la siguiente fase hasta que alguien entrara a la
// pantalla y apretara ese boton solo para esto.
async function advanceBracketIfStageComplete(db, seasonYear, stage) {
  if (stage === 'grupos') {
    if (await isGroupStageComplete(db, seasonYear)) await ensureSemifinals(db, seasonYear);
  } else if (stage === 'semifinal') {
    if (await isSemifinalStageComplete(db, seasonYear)) await ensureFinal(db, seasonYear);
  }
}

// Simula una sola ronda (jornada) de un grupo: la que contiene anchorMatchId
// si se indica (para el grupo del usuario, donde se quiere avanzar la misma
// ronda que el partido que el usuario esta jugando), o si no la primera ronda
// que todavia tenga partidos pendientes (para el resto de los grupos, que no
// tienen partido propio que sirva de ancla y si no se les hiciera avanzar
// quedarian congelados mientras el usuario juega el suyo jornada por jornada).
// Las rondas no tienen columna propia en copa_liga_matches: se reconstruyen
// agrupando de a (cupos del grupo / 2) partidos consecutivos por id, que es
// el orden en que ensureCopaLigaDraw los inserto (ronda por ronda).
async function simulateGroupRound(db, seasonYear, groupName, { anchorMatchId, excludeClubId } = {}) {
  const groupMatches = await db
    .prepare(`SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'grupos' AND group_name = ? ORDER BY id ASC`)
    .all(seasonYear, groupName);
  if (!groupMatches.length) return [];

  const groupSizeRow = await db
    .prepare('SELECT COUNT(*) as c FROM copa_liga_groups WHERE season_year = ? AND group_name = ?')
    .get(seasonYear, groupName);
  const perRound = Math.max(1, Math.floor((groupSizeRow.c || 4) / 2));

  let roundStart;
  if (anchorMatchId != null) {
    const idx = groupMatches.findIndex((m) => m.id === anchorMatchId);
    if (idx === -1) return [];
    roundStart = Math.floor(idx / perRound) * perRound;
  } else {
    const idx = groupMatches.findIndex((m) => m.played === 0);
    if (idx === -1) return [];
    roundStart = Math.floor(idx / perRound) * perRound;
  }

  const roundMatches = groupMatches.slice(roundStart, roundStart + perRound);
  const results = [];
  for (const m of roundMatches) {
    if (m.played) continue;
    if (m.id === anchorMatchId) continue;
    if (excludeClubId && (m.home_club_id === excludeClubId || m.away_club_id === excludeClubId)) continue;
    results.push(await playCopaLigaMatch(db, seasonYear, m, { allowPenalties: false }));
  }
  return results;
}

async function getGroupWinner(db, seasonYear, groupName) {
  const standings = await getGroupStandings(db, seasonYear, groupName);
  return standings.length ? standings[0].club_id : null;
}

// Crea las semifinales (ida y vuelta) una vez que los 4 grupos terminaron,
// emparejando a los campeones de grupo de forma aleatoria. Idempotente.
async function ensureSemifinals(db, seasonYear) {
  const existingRow = await db
    .prepare(`SELECT COUNT(*) as c FROM copa_liga_matches WHERE season_year = ? AND stage = 'semifinal'`)
    .get(seasonYear);
  if (existingRow.c > 0) return;
  if (!(await isGroupStageComplete(db, seasonYear))) return;

  const winners = [];
  for (const g of GROUP_NAMES) {
    const w = await getGroupWinner(db, seasonYear, g);
    if (w != null) winners.push(w);
  }
  if (winners.length < 4) return;

  // Se llama una sola vez (el guard de arriba es idempotente: una vez creadas
  // las semifinales no se vuelve a entrar aca), justo cuando se sabe quien NO
  // avanzo de grupos - momento ideal para que la dirigencia reaccione sin
  // esperar al cierre de temporada si el club del usuario quedo afuera ahi.
  await applyCopaLigaEliminationHit(db, seasonYear, winners, {
    reason: 'Eliminado de la Copa de la Liga en la fase de grupos',
    confidenceDelta: -8,
    reputationDelta: -5,
  });

  const shuffled = shuffle(winners);
  const insert = db.prepare(
    `INSERT INTO copa_liga_matches (season_year, stage, tie_slot, leg, home_club_id, away_club_id) VALUES (?, 'semifinal', ?, ?, ?, ?)`
  );
  for (let tie = 0; tie < 2; tie++) {
    const home = shuffled[tie * 2];
    const away = shuffled[tie * 2 + 1];
    await insert.run(seasonYear, tie, 1, home, away); // ida
    await insert.run(seasonYear, tie, 2, away, home); // vuelta (localia invertida)
  }
}

async function isSemifinalStageComplete(db, seasonYear) {
  const row = await db
    .prepare(`SELECT COUNT(*) as c FROM copa_liga_matches WHERE season_year = ? AND stage = 'semifinal' AND played = 0`)
    .get(seasonYear);
  const total = await db
    .prepare(`SELECT COUNT(*) as c FROM copa_liga_matches WHERE season_year = ? AND stage = 'semifinal'`)
    .get(seasonYear);
  return total.c > 0 && row.c === 0;
}

// Juega la siguiente pata de semifinal pendiente (una por llamada, para poder
// resolver el agregado tie por tie una vez jugadas ambas patas).
async function simulateNextSemifinalLeg(db, seasonYear) {
  const next = await db
    .prepare(
      `SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'semifinal' AND played = 0 ORDER BY tie_slot, leg LIMIT 1`
    )
    .get(seasonYear);
  if (!next) return null;
  // Las patas de ida nunca se definen por penales (solo cuenta el agregado).
  return playCopaLigaMatch(db, seasonYear, next, { allowPenalties: false });
}

// Resuelve el ganador de un cruce de semifinal por marcador global una vez
// jugadas ambas patas; si hay igualdad agregada, se define por penales.
async function resolveSemifinalTie(db, seasonYear, tieSlot) {
  const legs = await db
    .prepare(`SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'semifinal' AND tie_slot = ? ORDER BY leg`)
    .all(seasonYear, tieSlot);
  if (legs.length < 2 || legs.some((l) => !l.played)) return null;

  const [leg1, leg2] = legs;
  // leg1: home=A, away=B. leg2: home=B, away=A (localia invertida).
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
    await db.prepare(`UPDATE copa_liga_matches SET decided_by_penalties = 1 WHERE id = ?`).run(leg2.id);
  }

  return { tieSlot, teamA, teamB, aggA, aggB, winnerClubId, decidedByPenalties };
}

async function getSemifinalResults(db, seasonYear) {
  const results = [];
  for (let tie = 0; tie < 2; tie++) {
    const r = await resolveSemifinalTie(db, seasonYear, tie);
    if (r) results.push(r);
  }
  return results;
}

// Crea la final (partido unico, sede neutral) una vez resueltas ambas
// semifinales. Idempotente.
async function ensureFinal(db, seasonYear) {
  const existingRow = await db
    .prepare(`SELECT COUNT(*) as c FROM copa_liga_matches WHERE season_year = ? AND stage = 'final'`)
    .get(seasonYear);
  if (existingRow.c > 0) return;
  if (!(await isSemifinalStageComplete(db, seasonYear))) return;

  const semis = await getSemifinalResults(db, seasonYear);
  if (semis.length < 2) return;

  // Igual que en ensureSemifinals: el guard de arriba hace que esto corra una
  // sola vez, justo cuando se sabe quien perdio su semifinal - momento ideal
  // para la reaccion de la dirigencia si fue el club del usuario.
  const semifinalLosers = semis.map((s) => (s.winnerClubId === s.teamA ? s.teamB : s.teamA));
  await applyCopaLigaEliminationHit(db, seasonYear, semifinalLosers, {
    reason: 'Eliminado de la Copa de la Liga en semifinales',
    confidenceDelta: -3,
    reputationDelta: -2,
    treatListAsEliminated: true,
  });

  await db
    .prepare(`INSERT INTO copa_liga_matches (season_year, stage, home_club_id, away_club_id) VALUES (?, 'final', ?, ?)`)
    .run(seasonYear, semis[0].winnerClubId, semis[1].winnerClubId);
}

async function isCopaLigaComplete(db, seasonYear) {
  const final = await db
    .prepare(`SELECT played FROM copa_liga_matches WHERE season_year = ? AND stage = 'final'`)
    .get(seasonYear);
  return !!final && final.played === 1;
}

// Avanza el torneo lo que se pueda en un solo paso: termina grupos, arma y
// juega semifinales (pata por pata), arma y juega la final. Se puede llamar
// repetidamente hasta que isCopaLigaComplete devuelva true.
async function advanceCopaLiga(db, seasonYear) {
  await ensureCopaLigaDraw(db, seasonYear);

  if (!(await isGroupStageComplete(db, seasonYear))) {
    // Una ronda (jornada) por grupo, no toda la fase de grupos de un golpe:
    // simulateGroupStage jugaba TODOS los partidos pendientes de los 4 grupos
    // en una sola transaccion sin punto de corte, que era lo que de verdad
    // colgaba el avance automatico de temporada cuando la fase de grupos
    // todavia no se habia tocado (ver el comentario sobre el deadline en
    // simulateRemainingCopaLiga mas abajo: entre pasos se puede cortar por
    // tiempo, pero no a mitad de un paso).
    const groupNames = await db
      .prepare(`SELECT DISTINCT group_name FROM copa_liga_matches WHERE season_year = ? AND stage = 'grupos'`)
      .all(seasonYear);
    const matches = [];
    for (const { group_name } of groupNames) {
      matches.push(...(await simulateGroupRound(db, seasonYear, group_name, {})));
    }
    if (matches.length) await tickInjuriesOneWeek(db, seasonYear);
    return { stage: 'grupos', matches };
  }

  await ensureSemifinals(db, seasonYear);
  if (!(await isSemifinalStageComplete(db, seasonYear))) {
    const leg = await simulateNextSemifinalLeg(db, seasonYear);
    if (leg) await tickInjuriesOneWeek(db, seasonYear);
    return { stage: 'semifinal', matches: leg ? [leg] : [] };
  }

  await ensureFinal(db, seasonYear);
  const final = await db.prepare(`SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'final'`).get(seasonYear);
  if (final && !final.played) {
    const played = await playCopaLigaMatch(db, seasonYear, final, { allowPenalties: true });
    await tickInjuriesOneWeek(db, seasonYear);
    return { stage: 'final', matches: [played] };
  }

  return { stage: 'completa', matches: [] };
}

// deadline: ver el comentario equivalente en league.js simulateRemainingLeague.
async function simulateRemainingCopaLiga(db, seasonYear, { deadline } = {}) {
  const steps = [];
  let guard = 0;
  while (!(await isCopaLigaComplete(db, seasonYear)) && guard < 200) {
    const step = await advanceCopaLiga(db, seasonYear);
    steps.push(step);
    if (step.stage === 'completa') break;
    guard++;
    if (deadline && Date.now() >= deadline) break;
  }
  return steps;
}

async function getCopaLigaFinalists(db, seasonYear) {
  const final = await db
    .prepare(`SELECT * FROM copa_liga_matches WHERE season_year = ? AND stage = 'final' AND played = 1`)
    .get(seasonYear);
  if (!final) return null;
  const loserId = final.winner_club_id === final.home_club_id ? final.away_club_id : final.home_club_id;
  return { championId: final.winner_club_id, runnerUpId: loserId };
}

async function getCopaLigaChampion(db, seasonYear) {
  const finalists = await getCopaLigaFinalists(db, seasonYear);
  if (!finalists) return null;
  const club = await db.prepare('SELECT name FROM clubs WHERE id = ?').get(finalists.championId);
  return club ? club.name : null;
}

// clubIds: con treatListAsEliminated, la lista ES de clubes eliminados
// (perdedores de semifinal); sin ese flag, es la lista de clubes que SI
// avanzaron (campeones de grupo), y se eliminado es "participaba en la copa
// de la liga esta temporada y no quedo en esa lista".
async function applyCopaLigaEliminationHit(db, seasonYear, clubIds, { reason, confidenceDelta, reputationDelta, treatListAsEliminated }) {
  try {
    const { getCareer, applyReputationHit } = require('./board');
    const career = await getCareer(db);
    if (!career || career.status !== 'activo' || career.club_id == null) return;

    let eliminated;
    if (treatListAsEliminated) {
      eliminated = clubIds.includes(career.club_id);
    } else {
      const participatesRow = await db
        .prepare('SELECT COUNT(*) as c FROM copa_liga_groups WHERE season_year = ? AND club_id = ?')
        .get(seasonYear, career.club_id);
      eliminated = participatesRow.c > 0 && !clubIds.includes(career.club_id);
    }
    if (!eliminated) return;

    await applyReputationHit(db, seasonYear, { confidenceDelta, reputationDelta, reason });
  } catch (err) {
    console.error('applyCopaLigaEliminationHit fallo:', err);
  }
}

module.exports = {
  GROUP_NAMES,
  ensureCopaLigaDraw,
  advanceBracketIfStageComplete,
  getGroupClubs,
  getGroupStandings,
  getAllGroupsOverview,
  isGroupStageComplete,
  simulateGroupRound,
  playCopaLigaMatch,
  ensureSemifinals,
  getSemifinalResults,
  isSemifinalStageComplete,
  ensureFinal,
  isCopaLigaComplete,
  advanceCopaLiga,
  simulateRemainingCopaLiga,
  getCopaLigaFinalists,
  getCopaLigaChampion,
};
