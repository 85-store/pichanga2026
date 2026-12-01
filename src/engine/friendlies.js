// Amistosos: el usuario puede proponerle un partido amistoso a CUALQUIER otro
// club activo (de cualquier division), pero el rival tiene que aceptar - no
// se resuelve el partido al tiro, se resuelve primero la invitacion (al
// instante, como una oferta de prestamo) y solo si acepta queda un partido
// amistoso pendiente, jugable igual que cualquier otro (motor en vivo via
// live-match.js, kind='amistoso').
const { chance } = require('./random');
const { getCareer } = require('./board');

// Probabilidad de que el rival acepte, segun que tan grande es comparado con
// el club del usuario (se usa el presupuesto de fichajes como proxy de
// prestigio/tamano, ya calculado para cada club - ver backfillClubBudgets en
// db/index.js): un club bastante mas chico casi siempre acepta (le conviene
// la vidriera), uno bastante mas grande casi siempre pasa.
function acceptanceChance(myBudget, rivalBudget) {
  const ratio = (rivalBudget || 1) / (myBudget || 1);
  if (ratio <= 0.6) return 0.85;
  if (ratio <= 1.15) return 0.65;
  if (ratio <= 2) return 0.4;
  return 0.2;
}

async function requestFriendly(db, opponentClubId, seasonYear) {
  const career = await getCareer(db);
  if (!career || !career.club_id) throw new Error('No tienes un club a cargo.');
  const myClubId = career.club_id;
  if (Number(opponentClubId) === myClubId) throw new Error('No puedes desafiarte a ti mismo.');

  const opponent = await db.prepare('SELECT * FROM clubs WHERE id = ? AND active = 1').get(opponentClubId);
  if (!opponent) throw new Error('Club no encontrado.');
  const myClub = await db.prepare('SELECT * FROM clubs WHERE id = ?').get(myClubId);

  const existingRow = await db
    .prepare(
      `SELECT COUNT(*) as c FROM friendly_matches WHERE played = 0
       AND ((home_club_id = ? AND away_club_id = ?) OR (home_club_id = ? AND away_club_id = ?))`
    )
    .get(myClubId, opponentClubId, opponentClubId, myClubId);
  if (existingRow.c > 0) {
    throw new Error(`Ya tienes un amistoso pendiente con ${opponent.name}.`);
  }

  const prob = acceptanceChance(myClub.budget, opponent.budget);
  const accepted = chance(prob);
  if (!accepted) {
    return { accepted: false, opponentName: opponent.name };
  }

  const info = await db
    .prepare(
      `INSERT INTO friendly_matches (season_year, home_club_id, away_club_id) VALUES (?, ?, ?)`
    )
    .run(seasonYear, myClubId, opponentClubId);
  return { accepted: true, opponentName: opponent.name, matchId: info.lastInsertRowid };
}

async function getPendingFriendlies(db) {
  const career = await getCareer(db);
  if (!career || !career.club_id) return [];
  const clubId = career.club_id;
  const rows = await db
    .prepare(
      `SELECT fm.*, hc.name as home_name, hc.short_name as home_short_name, hc.crest_url as home_crest,
              ac.name as away_name, ac.short_name as away_short_name, ac.crest_url as away_crest
       FROM friendly_matches fm
       JOIN clubs hc ON hc.id = fm.home_club_id
       JOIN clubs ac ON ac.id = fm.away_club_id
       WHERE fm.played = 0 AND (fm.home_club_id = ? OR fm.away_club_id = ?)
       ORDER BY fm.id DESC`
    )
    .all(clubId, clubId);
  return rows.map((m) => ({ ...m, isHome: m.home_club_id === clubId }));
}

module.exports = { requestFriendly, getPendingFriendlies };
