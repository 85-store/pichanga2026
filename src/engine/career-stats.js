// Historial del entrenador en su cargo actual: record general (victorias,
// empates, derrotas, goles) a traves de las 4 competiciones nacionales mas
// amistosos, el record especifico contra rivales historicos (clasicos), y los
// titulos ganados con este club. Todo se recalcula en caliente a partir de
// fixtures/copa_matches/etc filtrando por hired_season en vez de llevar
// contadores aparte, porque esas tablas nunca se borran entre temporadas (se
// acumulan por season_year) asi que alcanza con filtrar desde que arranco
// este cargo - si lo echan y lo contratan de nuevo (otro club u otro hired_season),
// createCareer en board.js resetea matches_managed y pisa hired_season, y este
// historial automaticamente deja de contar lo del cargo anterior.
const { getCareer } = require('./board');
const { isRivalryPair } = require('./career-events');

function emptyRecord() {
  return { played: 0, won: 0, drawn: 0, lost: 0, goalsFor: 0, goalsAgainst: 0 };
}

function addResult(record, isHome, homeGoals, awayGoals) {
  const goalsFor = isHome ? homeGoals : awayGoals;
  const goalsAgainst = isHome ? awayGoals : homeGoals;
  record.played += 1;
  record.goalsFor += goalsFor;
  record.goalsAgainst += goalsAgainst;
  if (goalsFor > goalsAgainst) record.won += 1;
  else if (goalsFor < goalsAgainst) record.lost += 1;
  else record.drawn += 1;
}

async function competitionRows(db, table, clubId, fromSeason, extraWhere) {
  return db
    .prepare(
      `SELECT m.*, hc.name as home_name, ac.name as away_name
       FROM ${table} m
       JOIN clubs hc ON hc.id = m.home_club_id
       JOIN clubs ac ON ac.id = m.away_club_id
       WHERE m.played = 1 AND m.season_year >= ?
       AND (m.home_club_id = ? OR m.away_club_id = ?)${extraWhere || ''}`
    )
    .all(fromSeason, clubId, clubId);
}

async function getCareerStats(db) {
  const career = await getCareer(db);
  if (!career || !career.club_id) return null;
  const clubId = career.club_id;
  const fromSeason = career.hired_season || 0;

  const COMPETITIONS = [
    { table: 'fixtures', label: 'Liga' },
    { table: 'copa_matches', label: 'Copa Chile' },
    { table: 'super_copa_matches', label: 'Supercopa' },
    { table: 'copa_liga_matches', label: 'Copa de la Liga' },
  ];

  const ROUND_LABEL = {
    fixtures: (m) => `Jornada ${m.jornada}`,
    copa_matches: (m) => m.round_name,
    super_copa_matches: (m) => (m.stage === 'final' ? 'Final' : 'Semifinal'),
    copa_liga_matches: (m) =>
      m.stage === 'grupos' ? 'Fase de grupos' : m.stage === 'semifinal' ? `Semifinal · ${m.leg === 1 ? 'Ida' : 'Vuelta'}` : 'Final',
  };

  const overall = emptyRecord();
  const clasico = emptyRecord();
  const byCompetition = [];
  const clasicoMatches = [];

  for (const comp of COMPETITIONS) {
    const rows = await competitionRows(db, comp.table, clubId, fromSeason);
    const record = emptyRecord();
    for (const m of rows) {
      const isHome = m.home_club_id === clubId;
      addResult(record, isHome, m.home_goals, m.away_goals);
      addResult(overall, isHome, m.home_goals, m.away_goals);
      if (isRivalryPair(m.home_name, m.away_name)) {
        addResult(clasico, isHome, m.home_goals, m.away_goals);
        const goalsFor = isHome ? m.home_goals : m.away_goals;
        const goalsAgainst = isHome ? m.away_goals : m.home_goals;
        clasicoMatches.push({
          seasonYear: m.season_year,
          competition: comp.label,
          roundLabel: ROUND_LABEL[comp.table](m),
          isHome,
          rivalName: isHome ? m.away_name : m.home_name,
          goalsFor,
          goalsAgainst,
          resultTag: goalsFor > goalsAgainst ? 'win' : goalsFor < goalsAgainst ? 'loss' : 'draw',
        });
      }
    }
    byCompetition.push({ label: comp.label, ...record });
  }

  clasicoMatches.sort((a, b) => b.seasonYear - a.seasonYear);

  const friendlyRows = await competitionRows(db, 'friendly_matches', clubId, fromSeason);
  const friendlies = emptyRecord();
  for (const m of friendlyRows) {
    addResult(friendlies, m.home_club_id === clubId, m.home_goals, m.away_goals);
  }

  const titleRows = await db
    .prepare(
      `SELECT title_name, season_year FROM club_titles WHERE club_id = ? AND season_year >= ? ORDER BY season_year DESC, id DESC`
    )
    .all(clubId, fromSeason);

  const titleCounts = new Map();
  for (const t of titleRows) titleCounts.set(t.title_name, (titleCounts.get(t.title_name) || 0) + 1);
  const titles = [...titleCounts.entries()].map(([title_name, count]) => ({ title_name, count }));

  return {
    hiredSeason: career.hired_season,
    managerName: career.manager_name,
    overall,
    clasico,
    clasicoMatches,
    friendlies,
    byCompetition,
    titles,
    titleHistory: titleRows,
  };
}

module.exports = { getCareerStats };
