// Motor de liga: calendario, simulacion de jornadas, tabla de posiciones y
// ascenso/descenso real entre Primera A y Primera B al cerrar la temporada.
const { generateRoundRobin } = require('./fixtures');
const { simulateMatch, decidePenalties } = require('./match');
const { recordMatchStats } = require('./finalize-match');
const { tickInjuriesOneWeek } = require('./injuries');

const DIVISIONS = ['Primera A', 'Primera B'];
const RELEGATION_SPOTS = 2; // ultimos 2 de Primera A descienden
const PROMOTION_SPOTS = 2; // primeros 2 de Primera B ascienden

async function generateSeasonFixtures(db, seasonYear) {
  for (const division of DIVISIONS) {
    const existingRow = await db
      .prepare('SELECT COUNT(*) as c FROM fixtures WHERE season_year = ? AND division = ?')
      .get(seasonYear, division);
    if (existingRow.c > 0) continue;

    const clubRows = await db.prepare('SELECT id FROM clubs WHERE division = ? AND active = 1 ORDER BY id').all(division);
    const clubs = clubRows.map((c) => c.id);
    if (clubs.length < 2) continue;

    const rounds = generateRoundRobin(clubs);
    const sql = `INSERT INTO fixtures (season_year, division, jornada, home_club_id, away_club_id) VALUES (?, ?, ?, ?, ?)`;
    // Un solo batch para todo el calendario de la division (cientos de
    // partidos) en vez de un .run() awaiteado por partido: contra una base
    // remota de Turso eso era la mayor parte del tiempo que tardaba crear
    // una partida nueva.
    const stmts = [];
    for (let idx = 0; idx < rounds.length; idx++) {
      for (const [home, away] of rounds[idx]) {
        stmts.push({ sql, args: [seasonYear, division, idx + 1, home, away] });
      }
    }
    if (stmts.length) await db.batch(stmts);
  }
}

async function getStandings(db, seasonYear, division) {
  const clubs = await db.prepare('SELECT id, name, crest_url FROM clubs WHERE division = ? AND active = 1').all(division);
  const table = new Map(
    clubs.map((c) => [
      c.id,
      { club_id: c.id, name: c.name, crest_url: c.crest_url, pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, dif: 0, pts: 0 },
    ])
  );

  const played = await db
    .prepare('SELECT * FROM fixtures WHERE season_year = ? AND division = ? AND played = 1')
    .all(seasonYear, division);

  for (const m of played) {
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

async function getNextJornada(db, seasonYear, division) {
  const row = await db
    .prepare(`SELECT MIN(jornada) as j FROM fixtures WHERE season_year = ? AND division = ? AND played = 0`)
    .get(seasonYear, division);
  return row ? row.j : null;
}

async function totalJornadas(db, seasonYear, division) {
  const row = await db
    .prepare('SELECT MAX(jornada) as j FROM fixtures WHERE season_year = ? AND division = ?')
    .get(seasonYear, division);
  return row ? row.j : 0;
}

async function playMatch(db, seasonYear, fixtureId, homeClubId, awayClubId) {
  const homePlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(homeClubId);
  const awayPlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(awayClubId);

  const result = await simulateMatch(homePlayers, awayPlayers, { db, seasonYear, homeClubId, awayClubId });

  await db.prepare('UPDATE fixtures SET home_goals = ?, away_goals = ?, played = 1 WHERE id = ?').run(
    result.homeGoals,
    result.awayGoals,
    fixtureId
  );

  await recordMatchStats(db, seasonYear, homeClubId, awayClubId, {
    homeGoals: result.homeGoals,
    awayGoals: result.awayGoals,
    homeLineup: result.homeLineup,
    awayLineup: result.awayLineup,
    events: result.events,
  });

  return {
    fixtureId,
    homeClubId,
    awayClubId,
    homeGoals: result.homeGoals,
    awayGoals: result.awayGoals,
    events: result.events,
  };
}

// excludeClubId: el club que dirige el usuario nunca se resuelve con el motor
// rapido via este botón de "Simular jornada" — sus partidos los tiene que
// jugar en vivo (la misma regla que ya exige assertPlaysInOrder en
// match-api.js). Sin esto, este atajo le "robaba" el partido al usuario sin
// que lo jugara, dejandolo sin poder verlo despues.
// deadline: corta a mitad de jornada si hace falta (no solo entre jornadas -
// ver el comentario de simulateRemainingLeague mas abajo): con ~15 partidos
// por jornada entre las 2 divisiones, cada uno con varios round-trips propios
// a Turso, una sola jornada ya podia superar el presupuesto completo de
// doAdvanceSeason. Cortar a mitad de jornada es seguro: cada partido ya
// jugado queda persistido (played=1) y getNextJornada solo mira los fixtures
// que todavia falten de esa misma jornada en el proximo llamado.
async function simulateJornada(db, seasonYear, excludeClubId, { deadline } = {}) {
  const results = { jornada: null, matches: [] };
  const tx = await db.transaction('write');
  try {
    for (const division of DIVISIONS) {
      const jornada = await getNextJornada(tx, seasonYear, division);
      if (jornada == null) continue;
      if (results.jornada == null) results.jornada = jornada;
      const fixtures = await tx
        .prepare('SELECT * FROM fixtures WHERE season_year = ? AND division = ? AND jornada = ? AND played = 0')
        .all(seasonYear, division, jornada);
      for (const f of fixtures) {
        if (excludeClubId != null && (f.home_club_id === excludeClubId || f.away_club_id === excludeClubId)) continue;
        const match = await playMatch(tx, seasonYear, f.id, f.home_club_id, f.away_club_id);
        results.matches.push({ ...match, division, jornada });
        if (deadline && Date.now() >= deadline) break;
      }
      if (deadline && Date.now() >= deadline) break;
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  if (results.matches.length) await tickInjuriesOneWeek(db, seasonYear);
  return results;
}

async function isLeagueComplete(db, seasonYear) {
  for (const division of DIVISIONS) {
    if ((await getNextJornada(db, seasonYear, division)) != null) return false;
  }
  return true;
}

// deadline: timestamp limite (Date.now() + presupuesto) para no colgar la
// funcion serverless completando de golpe toda una liga de ~30 clubes de una
// temporada recien empezada (cientos de partidos, cada uno con sus propios
// round-trips a Turso). Sin esto, /api/calendar (que dispara esto solo cuando
// al usuario no le queda nada pendiente) y el boton "Avanzar temporada"
// colgaban el pedido por minutos. Al cortar por tiempo, deja lo jugado hasta
// ahi ya persistido (cada jornada es su propia transaccion) y el llamador
// (doAdvanceSeason) reintenta en el siguiente pedido hasta completarla.
async function simulateRemainingLeague(db, seasonYear, { deadline } = {}) {
  const all = { jornadas: [] };
  while (!(await isLeagueComplete(db, seasonYear))) {
    all.jornadas.push(await simulateJornada(db, seasonYear, null, { deadline }));
    if (deadline && Date.now() >= deadline) break;
  }
  return all;
}

// Juega un partido de definicion suelto (no ligado a ninguna fecha del
// calendario): si termina empatado se define por penales, igual que una
// llave de Copa. Siempre se resuelve con el motor rapido (nunca en vivo,
// aunque el club del usuario este en la definicion) - mismo criterio que ya
// usa la Supercopa para sus partidos, que tampoco se juegan interactivamente.
async function playTitleDecider(db, seasonYear, homeClubId, awayClubId) {
  const homePlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(homeClubId);
  const awayPlayers = await db
    .prepare("SELECT * FROM players WHERE club_id = ? AND status IN ('activo','lesionado')")
    .all(awayClubId);
  const result = await simulateMatch(homePlayers, awayPlayers, { db, seasonYear, homeClubId, awayClubId });

  let winnerClubId;
  let decidedByPenalties = false;
  if (result.homeGoals !== result.awayGoals) {
    winnerClubId = result.homeGoals > result.awayGoals ? homeClubId : awayClubId;
  } else {
    decidedByPenalties = true;
    winnerClubId = decidePenalties(result.homeStrength, result.awayStrength) === 'home' ? homeClubId : awayClubId;
  }

  await recordMatchStats(db, seasonYear, homeClubId, awayClubId, {
    homeGoals: result.homeGoals,
    awayGoals: result.awayGoals,
    homeLineup: result.homeLineup,
    awayLineup: result.awayLineup,
    events: result.events,
  });

  return { homeClubId, awayClubId, homeGoals: result.homeGoals, awayGoals: result.awayGoals, winnerClubId, decidedByPenalties };
}

// Definicion a ida y vuelta cuando quedan exactamente 2 clubes empatados en
// la punta (el caso normal): localia invertida en la vuelta, gana el
// marcador global y si sigue empatado se define por penales, igual criterio
// que las llaves ida/vuelta de copa-liga.js y conmebol.js.
async function playTitleDeciderTwoLegged(db, seasonYear, clubA, clubB) {
  const leg1 = await playTitleDecider(db, seasonYear, clubA.club_id, clubB.club_id);
  const leg2 = await playTitleDecider(db, seasonYear, clubB.club_id, clubA.club_id);
  const aggA = leg1.homeGoals + leg2.awayGoals;
  const aggB = leg1.awayGoals + leg2.homeGoals;

  let winnerClubId;
  let decidedByPenalties = false;
  if (aggA !== aggB) {
    winnerClubId = aggA > aggB ? clubA.club_id : clubB.club_id;
  } else {
    decidedByPenalties = true;
    winnerClubId = decidePenalties(50, 50) === 'home' ? clubA.club_id : clubB.club_id;
  }

  const winnerRow = winnerClubId === clubA.club_id ? clubA : clubB;
  const matches = [{
    home: clubA.name,
    away: clubB.name,
    twoLegged: true,
    legs: [
      { home: clubA.name, away: clubB.name, homeGoals: leg1.homeGoals, awayGoals: leg1.awayGoals },
      { home: clubB.name, away: clubA.name, homeGoals: leg2.homeGoals, awayGoals: leg2.awayGoals },
    ],
    aggHome: aggA,
    aggAway: aggB,
    decidedByPenalties,
    winner: winnerRow.name,
  }];
  return { winner: winnerRow, matches };
}

// Arma una llave de eliminacion directa entre los clubes empatados en puntos
// en la punta de la tabla cuando son mas de 2 (se emparejan de a pares por
// orden de la tabla - el que queda solo en una ronda impar pasa directo a la
// siguiente, como un bye). Cada cruce se resuelve a partido unico. Devuelve
// el ganador final y el detalle de cada partido jugado, para mostrarlo en el
// resumen de fin de temporada.
async function resolveChampionTieBracket(db, seasonYear, tiedRows) {
  let round = tiedRows;
  const matches = [];
  while (round.length > 1) {
    const next = [];
    for (let i = 0; i < round.length; i += 2) {
      if (i + 1 >= round.length) {
        next.push(round[i]);
        continue;
      }
      const home = round[i];
      const away = round[i + 1];
      const played = await playTitleDecider(db, seasonYear, home.club_id, away.club_id);
      const winnerRow = played.winnerClubId === home.club_id ? home : away;
      matches.push({
        home: home.name,
        away: away.name,
        homeGoals: played.homeGoals,
        awayGoals: played.awayGoals,
        decidedByPenalties: played.decidedByPenalties,
        winner: winnerRow.name,
      });
      next.push(winnerRow);
    }
    round = next;
  }
  return { winner: round[0], matches };
}

// Punto de entrada: a 2 clubes empatados se define a ida y vuelta, a 3 o mas
// se arma la llave de partido unico (ver resolveChampionTieBracket).
async function resolveChampionTie(db, seasonYear, tiedRows) {
  if (tiedRows.length === 2) {
    return playTitleDeciderTwoLegged(db, seasonYear, tiedRows[0], tiedRows[1]);
  }
  return resolveChampionTieBracket(db, seasonYear, tiedRows);
}

// Aplica ascenso/descenso real: ultimos 2 de Primera A bajan, primeros 2 de
// Primera B suben, e inscribe el campeon de cada division en club_titles. Si
// dos o mas clubes llegan empatados en puntos a la punta de la tabla, el
// titulo ya no se reparte por diferencia de gol: se define jugando (ver
// resolveChampionTie).
async function applyPromotionRelegation(db, seasonYear) {
  const tableA = await getStandings(db, seasonYear, 'Primera A');
  const tableB = await getStandings(db, seasonYear, 'Primera B');

  const events = { champion: null, relegated: [], promoted: [], championPlayoff: null };

  if (tableA.length) {
    const tied = tableA.filter((r) => r.pts === tableA[0].pts);
    let championRow = tableA[0];
    let runnerUpRow = tableA.length > 1 ? tableA[1] : null;

    if (tied.length > 1) {
      const { winner, matches } = await resolveChampionTie(db, seasonYear, tied);
      championRow = winner;
      events.championPlayoff = { tiedClubs: tied.map((r) => r.name), matches };
      if (tied.length === 2) {
        runnerUpRow = tied.find((r) => r.club_id !== championRow.club_id) || runnerUpRow;
      }
    }

    await db.prepare(`INSERT INTO club_titles (club_id, season_year, title_name) VALUES (?, ?, ?)`).run(
      championRow.club_id,
      seasonYear,
      'Campeón Primera A'
    );
    events.champion = championRow.name;

    if (runnerUpRow) {
      await db.prepare(`INSERT INTO club_titles (club_id, season_year, title_name) VALUES (?, ?, ?)`).run(
        runnerUpRow.club_id,
        seasonYear,
        'Subcampeón Primera A'
      );
    }
  }

  const toRelegate = tableA.slice(-RELEGATION_SPOTS);
  const toPromote = tableB.slice(0, PROMOTION_SPOTS);

  for (const row of toRelegate) {
    await db.prepare("UPDATE clubs SET division = 'Primera B' WHERE id = ?").run(row.club_id);
    events.relegated.push(row.name);
  }
  for (const row of toPromote) {
    await db.prepare("UPDATE clubs SET division = 'Primera A' WHERE id = ?").run(row.club_id);
    events.promoted.push(row.name);
  }

  return events;
}

module.exports = {
  DIVISIONS,
  RELEGATION_SPOTS,
  generateSeasonFixtures,
  getStandings,
  getNextJornada,
  totalJornadas,
  simulateJornada,
  playMatch,
  isLeagueComplete,
  simulateRemainingLeague,
  applyPromotionRelegation,
  playTitleDecider,
  resolveChampionTie,
};
