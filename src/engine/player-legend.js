// Modo LEYENDA: carrera de un solo jugador (no de un DT), temporadas rapidas
// resueltas por decisiones en vez de partido a partido - mismo espiritu que
// el modo "carrera" de simuladores tipo El Copero/ElCrack: estadisticas,
// titulos, ofertas y eventos resumidos por temporada. Vive aparte de la
// carrera de entrenador (tabla `career`): ambos pueden coexistir en la misma
// partida sin interferirse.
const { chance, randInt, pick, weightedPick } = require('./random');

const POSITION_PROFILE = {
  Portero: { goalRate: 0, assistRate: 0 },
  Defensa: { goalRate: 0.05, assistRate: 0.08 },
  Mediocampista: { goalRate: 0.18, assistRate: 0.3 },
  Delantero: { goalRate: 0.45, assistRate: 0.15 },
};

const DIVISION_A_TITLES = ['Campeón de Primera A', 'Campeón de Copa Chile', 'Campeón de Supercopa'];
const DIVISION_B_TITLES = ['Ascenso campeón de Primera B'];

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

async function getLegend(db) {
  const legend = await db.prepare('SELECT * FROM player_legend WHERE id = 1').get();
  if (!legend || legend.status === 'inactivo') return { legend: null, club: null, log: [] };
  const club = legend.club_id ? await db.prepare('SELECT * FROM clubs WHERE id = ?').get(legend.club_id) : null;
  const pendingOfferClub = legend.pending_offer_club_id
    ? await db.prepare('SELECT * FROM clubs WHERE id = ?').get(legend.pending_offer_club_id)
    : null;
  const log = await db.prepare('SELECT * FROM player_legend_log ORDER BY season_number DESC, id DESC LIMIT 30').all();
  return { legend, club, pendingOfferClub, log };
}

// Crea (o reinicia, si la anterior ya se retiro) la carrera de jugador.
async function startLegend(db, { fullName, position, clubId }) {
  if (!fullName || !fullName.trim()) throw new Error('Debes elegir un nombre para tu jugador.');
  if (!POSITION_PROFILE[position]) throw new Error('Posición inválida.');
  const existing = await db.prepare('SELECT status FROM player_legend WHERE id = 1').get();
  if (existing && existing.status === 'activo') throw new Error('Ya tienes una carrera de Leyenda en curso.');
  const club = await db.prepare('SELECT * FROM clubs WHERE id = ? AND active = 1').get(clubId);
  if (!club) throw new Error('Club no encontrado.');

  const overall = randInt(48, 58);
  const potential = clamp(overall + randInt(15, 35), overall, 95);

  await db.prepare(
    `INSERT INTO player_legend (id, status, full_name, position, club_id, age, season_number, overall, potential, reputation,
       career_goals, career_assists, career_apps, titles_count, pending_offer_club_id, retired_season)
     VALUES (1, 'activo', ?, ?, ?, 17, 0, ?, ?, 15, 0, 0, 0, 0, NULL, NULL)
     ON CONFLICT(id) DO UPDATE SET
       status = 'activo', full_name = excluded.full_name, position = excluded.position, club_id = excluded.club_id,
       age = 17, season_number = 0, overall = excluded.overall, potential = excluded.potential, reputation = 15,
       career_goals = 0, career_assists = 0, career_apps = 0, titles_count = 0, pending_offer_club_id = NULL, retired_season = NULL`
  ).run(fullName.trim(), position, club.id, overall, potential);

  await db.prepare('DELETE FROM player_legend_log').run();

  return getLegend(db);
}

function performanceTag(expectedGoals, expectedAssists, goals, assists) {
  const score = (goals - expectedGoals) + (assists - expectedAssists) * 0.6;
  if (score >= 2) return 'good';
  if (score <= -2) return 'bad';
  return 'average';
}

function growthDelta(age, tag) {
  if (age <= 23) {
    if (tag === 'good') return randInt(2, 4);
    if (tag === 'average') return randInt(0, 2);
    return randInt(-1, 1);
  }
  if (age <= 29) {
    if (tag === 'good') return randInt(1, 2);
    if (tag === 'average') return randInt(0, 1);
    return randInt(-1, 0);
  }
  if (tag === 'good') return randInt(-1, 1);
  if (tag === 'average') return randInt(-2, -1);
  return randInt(-4, -2);
}

const SUMMARY_OPENERS = {
  good: [
    (c) => `Gran temporada de ${c.fullName} con ${c.clubName}:`,
    (c) => `${c.fullName} fue de lo mejor de ${c.clubName} esta temporada:`,
  ],
  average: [
    (c) => `Temporada correcta de ${c.fullName} en ${c.clubName}:`,
    (c) => `${c.fullName} sumó minutos en ${c.clubName}:`,
  ],
  bad: [
    (c) => `Temporada para el olvido de ${c.fullName} en ${c.clubName}:`,
    (c) => `${c.fullName} no logró asentarse en ${c.clubName}:`,
  ],
};

function buildSeasonSummary(ctx) {
  const opener = pick(SUMMARY_OPENERS[ctx.tag])(ctx);
  const stats = `${ctx.apps} partidos, ${ctx.goals} goles y ${ctx.assists} asistencias.`;
  const growthNote =
    ctx.delta > 0
      ? `Terminó la temporada en ascenso (${ctx.overallBefore} → ${ctx.overallAfter} de nivel).`
      : ctx.delta < 0
        ? `El nivel bajó un poco esta temporada (${ctx.overallBefore} → ${ctx.overallAfter}).`
        : `Se mantuvo estable en nivel (${ctx.overallAfter}).`;
  const titleNote = ctx.titleWon ? ` Además, se quedó con el título de ${ctx.titleWon}.` : '';
  const offerNote = ctx.offerClubName ? ` Al cierre de la temporada llegó una oferta de ${ctx.offerClubName}.` : '';
  return `${opener} ${stats} ${growthNote}${titleNote}${offerNote}`;
}

// Resuelve una temporada completa de un solo golpe (sin jugar partido a
// partido): estadisticas, progresion de nivel, titulo si corresponde, oferta
// de otro club si corresponde, y retiro por edad si corresponde.
async function simulateLegendSeason(db) {
  const legend = await db.prepare('SELECT * FROM player_legend WHERE id = 1').get();
  if (!legend || legend.status !== 'activo') throw new Error('No tienes una carrera de Leyenda activa.');
  if (legend.pending_offer_club_id) throw new Error('Responde la oferta pendiente antes de seguir.');

  const club = await db.prepare('SELECT * FROM clubs WHERE id = ?').get(legend.club_id);
  const profile = POSITION_PROFILE[legend.position];
  const qualityMultiplier = 0.5 + legend.overall / 99;

  const apps = clamp(14 + Math.round((legend.overall / 99) * 16) + randInt(-4, 4), 4, 32);
  const expectedGoals = apps * profile.goalRate * qualityMultiplier;
  const expectedAssists = apps * profile.assistRate * qualityMultiplier;
  const goals = Math.max(0, Math.round(expectedGoals + randInt(-2, 2)));
  const assists = Math.max(0, Math.round(expectedAssists + randInt(-2, 2)));

  const tag = performanceTag(expectedGoals, expectedAssists, goals, assists);
  const delta = growthDelta(legend.age, tag);
  const overallBefore = legend.overall;
  const overallAfter = legend.age <= 29
    ? clamp(overallBefore + delta, 30, legend.potential)
    : clamp(overallBefore + delta, 25, 99);

  const repDelta = tag === 'good' ? randInt(6, 14) : tag === 'average' ? randInt(1, 4) : randInt(-10, -4);
  const reputation = clamp(legend.reputation + repDelta, 0, 100);

  // Titulo: chance proporcional al presupuesto del club (proxy de que tan
  // grande/competitivo es) y al nivel del jugador.
  let titleWon = null;
  const titleChance = clamp(0.04 + (club.budget / 40000) + legend.overall / 600, 0.04, 0.35);
  if (chance(titleChance)) {
    titleWon = club.division === 'Primera A' ? pick(DIVISION_A_TITLES) : pick(DIVISION_B_TITLES);
  }

  const seasonNumber = legend.season_number + 1;
  const age = legend.age + 1;

  // Oferta de otro club: solo si no se acaba de generar una antes, el
  // jugador sigue en edad competitiva y hay candidatos con mas presupuesto.
  let offerClubId = null;
  let offerClubName = null;
  if (age < 34) {
    const offerChance = clamp(0.08 + (reputation / 100) * 0.3 + (tag === 'good' ? 0.1 : 0), 0.05, 0.55);
    if (chance(offerChance)) {
      const candidates = await db
        .prepare('SELECT * FROM clubs WHERE active = 1 AND id != ? AND budget > ?')
        .all(legend.club_id, club.budget * 1.1);
      if (candidates.length) {
        const chosen = weightedPick(candidates.map((c) => ({ value: c, weight: c.budget })));
        offerClubId = chosen.id;
        offerClubName = chosen.name;
      }
    }
  }

  // Retiro por edad: cada vez mas probable despues de los 34, forzoso a los 40.
  let status = 'activo';
  let retiredSeason = null;
  if (age >= 40 || (age >= 34 && chance(clamp((age - 34) * 0.12, 0.1, 0.9)))) {
    status = 'retirado';
    retiredSeason = seasonNumber;
    offerClubId = null;
    offerClubName = null;
  }

  const summary = buildSeasonSummary({
    fullName: legend.full_name,
    clubName: club.name,
    tag,
    apps,
    goals,
    assists,
    overallBefore,
    overallAfter,
    delta: overallAfter - overallBefore,
    titleWon,
    offerClubName,
  });

  await db.prepare(
    `UPDATE player_legend SET
       age = ?, season_number = ?, overall = ?, reputation = ?,
       career_goals = career_goals + ?, career_assists = career_assists + ?, career_apps = career_apps + ?,
       titles_count = titles_count + ?, pending_offer_club_id = ?, status = ?, retired_season = ?
     WHERE id = 1`
  ).run(
    age,
    seasonNumber,
    overallAfter,
    reputation,
    goals,
    assists,
    apps,
    titleWon ? 1 : 0,
    offerClubId,
    status,
    retiredSeason
  );

  await db.prepare(
    `INSERT INTO player_legend_log (season_number, club_name, age, apps, goals, assists, overall_after, title_won, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(seasonNumber, club.name, age, apps, goals, assists, overallAfter, titleWon, summary);

  return getLegend(db);
}

async function respondToLegendOffer(db, accept) {
  const legend = await db.prepare('SELECT * FROM player_legend WHERE id = 1').get();
  if (!legend || legend.status !== 'activo') throw new Error('No tienes una carrera de Leyenda activa.');
  if (!legend.pending_offer_club_id) throw new Error('No tienes ninguna oferta pendiente.');

  if (accept) {
    await db.prepare('UPDATE player_legend SET club_id = ?, pending_offer_club_id = NULL, reputation = MIN(100, reputation + 5) WHERE id = 1')
      .run(legend.pending_offer_club_id);
  } else {
    await db.prepare('UPDATE player_legend SET pending_offer_club_id = NULL WHERE id = 1').run();
  }
  return getLegend(db);
}

module.exports = {
  getLegend,
  startLegend,
  simulateLegendSeason,
  respondToLegendOffer,
};
