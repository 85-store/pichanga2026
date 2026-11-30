// Ofertas desde Europa por jugadores del plantel del usuario que vienen
// jugando bien: a diferencia de las ofertas domesticas (transfer_offers, que
// se generan una sola vez por ventana de mercado), estas se evaluan despues
// de CADA partido del usuario y no dependen de que el mercado este abierto -
// la idea es que lleguen seguido, apenas un jugador se hace notar, y que
// ofrezcan plata muy por encima del valor de mercado real del jugador.
const { chance, pick, randInt } = require('./random');
const { ageInSeason } = require('./age');

// Nombres de clubes ficticios (nunca equipos reales) para no hacerse pasar
// por una institucion real ni sugerir que la oferta viene de un club
// existente de verdad.
const EURO_CLUBS = {
  Inglaterra: ['Thornbury United', 'Ashcombe City', 'Millhaven FC', 'Earlswood Rovers', 'Redcliffe Athletic'],
  España: ['Real Montalbán', 'Atlético Vallsur', 'Deportivo Sierralta', 'CD Peñarroya', 'Unión Ribadeo'],
  Italia: ['Calcio Monteverde', 'Unione Portofino', 'Vallorno Calcio', 'Serravalle 1922', 'Fortezza Calabria'],
  Alemania: ['SV Falkenheim', 'FC Lindenau', 'Rheinberg 05', 'Waldkirch Sport-Club', 'Steinfurt United'],
  Francia: ['AS Montclair', 'Olympique Vernon', 'FC Belcourt', 'Stade Lavoisier', 'Racing Fontenay'],
  Portugal: ['Sporting Vilanova', 'FC Costa Nova', 'Académico de Serpa', 'União de Caminha', 'Vitória de Alenquer'],
  'Países Bajos': ['FC Veerhuizen', 'SC Dalendam', 'VV Bosrand', 'Sparta Nieuwkerke', 'Veldrust Hoornveld'],
};
const EURO_COUNTRIES = Object.keys(EURO_CLUBS);

function pickEuropeanBuyer() {
  const country = pick(EURO_COUNTRIES);
  return { country, name: pick(EURO_CLUBS[country]) };
}

// Para cada jugador que participo en el partido del usuario, un puntaje de
// "se hizo notar" segun lo que hizo en ESE partido puntual (no su rating
// acumulado): goles, asistencias y la base de su nivel general.
function standoutScore(player, { scorerGoals, assisted }) {
  let score = 0;
  if (scorerGoals >= 1) score += 14;
  if (scorerGoals >= 2) score += 10; // doblete o mas
  if (assisted) score += 8;
  score += Math.max(0, player.rating - 60) * 0.6;
  return score;
}

// result: el mismo objeto { homeGoals, awayGoals, homeLineup, awayLineup, events } que recordMatchStats.
// Se llama SOLO si el club del usuario participo en este partido.
async function maybeEuropeanOffer(db, seasonYear, userClubId, homeClubId, awayClubId, result) {
  try {
    const userIsHome = userClubId === homeClubId;
    const userIsAway = userClubId === awayClubId;
    if (!userIsHome && !userIsAway) return;

    const lineup = userIsHome ? result.homeLineup : result.awayLineup;
    if (!lineup || !lineup.length) return;

    const scorers = userIsHome ? result.events.homeScorers : result.events.awayScorers;
    const goalsByPlayer = new Map();
    const assistedIds = new Set();
    for (const { scorer, assister } of scorers || []) {
      goalsByPlayer.set(scorer.id, (goalsByPlayer.get(scorer.id) || 0) + 1);
      if (assister) assistedIds.add(assister.id);
    }

    let best = null;
    let bestScore = 0;
    for (const player of lineup) {
      if (!player.is_real_player && player.is_real_player !== undefined) continue;
      const score = standoutScore(player, {
        scorerGoals: goalsByPlayer.get(player.id) || 0,
        assisted: assistedIds.has(player.id),
      });
      if (score > bestScore) {
        bestScore = score;
        best = player;
      }
    }
    if (!best || bestScore < 10) return;

    const existingRow = await db
      .prepare("SELECT COUNT(*) as c FROM european_offers WHERE player_id = ? AND status = 'pendiente'")
      .get(best.id);
    if (existingRow.c > 0) return;

    // bestScore ronda entre ~10 (asistencia nomas) y ~45+ (doblete de una figura);
    // se traduce a probabilidad de que algun ojeador europeo se haya fijado.
    const prob = Math.min(0.4, 0.05 + bestScore * 0.006);
    if (!chance(prob)) return;

    const freshPlayer = await db.prepare('SELECT * FROM players WHERE id = ?').get(best.id);
    if (!freshPlayer || freshPlayer.club_id !== userClubId) return;

    const age = ageInSeason(freshPlayer.birth_date, seasonYear);
    const { estimateMarketValue } = require('./market');
    const value = estimateMarketValue(freshPlayer.rating, freshPlayer.potential, age);
    const multiplier = 2.2 + Math.random() * 1.8; // oferta muy por sobre el valor real: "harta plata"
    const amount = Math.max(200, Math.round(value * multiplier));

    const buyer = pickEuropeanBuyer();
    await db
      .prepare(
        `INSERT INTO european_offers (season_year, player_id, buyer_name, buyer_country, offer_amount) VALUES (?, ?, ?, ?, ?)`
      )
      .run(seasonYear, freshPlayer.id, buyer.name, buyer.country, amount);
  } catch (err) {
    console.error('maybeEuropeanOffer fallo:', err);
  }
}

async function getEuropeanOffers(db) {
  return db
    .prepare(
      `SELECT eo.*, p.full_name as player_name, p.rating, p.position
       FROM european_offers eo JOIN players p ON p.id = eo.player_id
       WHERE eo.status = 'pendiente' ORDER BY eo.id DESC`
    )
    .all();
}

async function acceptEuropeanOffer(db, offerId, seasonYear) {
  const offer = await db.prepare('SELECT * FROM european_offers WHERE id = ?').get(offerId);
  if (!offer || offer.status !== 'pendiente') throw new Error('Esta oferta ya no está disponible.');
  const player = await db.prepare('SELECT * FROM players WHERE id = ?').get(offer.player_id);
  if (!player || !player.club_id) throw new Error('Jugador no disponible.');

  const sellerClubId = player.club_id;
  const buyerLabel = `${offer.buyer_name} (${offer.buyer_country})`;

  const tx = await db.transaction('write');
  try {
    await tx.prepare('UPDATE clubs SET budget = budget + ? WHERE id = ?').run(offer.offer_amount, sellerClubId);
    await tx.prepare("UPDATE players SET club_id = NULL, status = 'sin_club' WHERE id = ?").run(player.id);
    await tx.prepare(`UPDATE european_offers SET status = 'aceptada' WHERE id = ?`).run(offerId);
    await tx
      .prepare(`UPDATE european_offers SET status = 'expirada' WHERE player_id = ? AND status = 'pendiente' AND id != ?`)
      .run(player.id, offerId);
    await tx
      .prepare(`UPDATE transfer_offers SET status = 'expirada' WHERE player_id = ? AND status = 'pendiente'`)
      .run(player.id);

    await tx.prepare(
      `INSERT INTO transfers (player_id, season_year, from_club_id, to_club_id, type, fee_text) VALUES (?, ?, ?, NULL, 'venta', ?)`
    ).run(player.id, seasonYear, sellerClubId, `Transferido a ${buyerLabel} por US$${offer.offer_amount}K`);

    await tx.prepare(
      `INSERT INTO player_history_events (player_id, season_year, event_type, description) VALUES (?, ?, 'fichaje', ?)`
    ).run(player.id, seasonYear, `Se fue a Europa: ${buyerLabel}, por US$${offer.offer_amount}K.`);

    await tx.commit();
    return { ok: true };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

async function declineEuropeanOffer(db, offerId) {
  const offer = await db.prepare('SELECT * FROM european_offers WHERE id = ?').get(offerId);
  if (!offer || offer.status !== 'pendiente') throw new Error('Esta oferta ya no está disponible.');
  await db.prepare(`UPDATE european_offers SET status = 'rechazada' WHERE id = ?`).run(offerId);
  return { ok: true };
}

module.exports = {
  maybeEuropeanOffer,
  getEuropeanOffers,
  acceptEuropeanOffer,
  declineEuropeanOffer,
};
