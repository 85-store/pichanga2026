// MEDIOS: panel de analisis futbolistico generado por una IA de analisis
// propia de la simulacion (no dos panelistas humanos enfrentados en debate -
// ver commit que reemplazo el formato "duelo" anterior). El texto se arma
// combinando varios bloques de frases independientes (apertura + lectura
// tactica + dato opcional del partido + cierre) para que no se repita
// siempre la misma linea, y siempre se marca como ficticio: nunca hay una
// declaracion real de nadie.
const { chance, randInt } = require('./random');

// require perezoso: board.js llega a este modulo de forma transitiva via
// finalize-match.js/league.js/live-match.js, asi que requerirlo aqui arriba
// crearia un ciclo (mismo caso que team-identity.js).
function boardModule() {
  return require('./board');
}

const PERSONAS = {
  analista: {
    key: 'analista',
    name: 'Unidad de Análisis Pichanga IA',
    photo: 'media/analista.png',
    role: 'Análisis automatizado',
  },
};

// Aviso obligatorio en cada comentario generado: es un analisis automatico de
// la simulacion, no una nota periodistica real.
const DISCLAIMER =
  'Análisis generado automáticamente por la simulación de Pichanga 2026, no una nota periodística real.';

function listPersonas() {
  return Object.values(PERSONAS);
}

function pick(arr) {
  return arr[randInt(0, arr.length - 1)];
}

const MENTALITY_LABEL = { defensivo: 'de atrás', equilibrado: 'equilibrado', ofensivo: 'arriesgado' };

// --- Analisis de partido --------------------------------------------------
const MATCH_OPENERS = {
  win: [
    (c) => `Victoria ${c.forGoals}-${c.againstGoals} ${c.isHome ? 'como local' : 'de visita'} ante ${c.opponentName}.`,
    (c) => `Triunfo por ${c.forGoals}-${c.againstGoals} frente a ${c.opponentName}.`,
    (c) => `El equipo se quedó con los tres puntos: ${c.forGoals}-${c.againstGoals} a ${c.opponentName}.`,
    (c) => `Buen resultado ${c.isHome ? 'en casa' : 'afuera'}, ${c.forGoals}-${c.againstGoals} sobre ${c.opponentName}.`,
    (c) => `${c.forGoals}-${c.againstGoals} y tres puntos que quedan en casa tras superar a ${c.opponentName}.`,
  ],
  draw: [
    (c) => `Empate ${c.forGoals}-${c.againstGoals} ${c.isHome ? 'en condición de local' : 'como visitante'} ante ${c.opponentName}.`,
    (c) => `Reparto de puntos: ${c.forGoals}-${c.againstGoals} con ${c.opponentName}.`,
    (c) => `El marcador no se movió del ${c.forGoals}-${c.againstGoals} frente a ${c.opponentName}.`,
    (c) => `Un punto que deja sensaciones mixtas: ${c.forGoals}-${c.againstGoals} con ${c.opponentName}.`,
  ],
  loss: [
    (c) => `Derrota ${c.forGoals}-${c.againstGoals} ante ${c.opponentName}.`,
    (c) => `Tropiezo ${c.isHome ? 'en casa' : 'de visita'}: cayó ${c.forGoals}-${c.againstGoals} con ${c.opponentName}.`,
    (c) => `No pudo ante ${c.opponentName} y se fue con una caída por ${c.forGoals}-${c.againstGoals}.`,
    (c) => `Resultado adverso: ${c.forGoals}-${c.againstGoals} frente a ${c.opponentName}.`,
  ],
};

const MATCH_TACTICAL_NOTES = {
  win: [
    (c) => `El planteo ${c.mentalityLabel} le funcionó bien al entrenador en este partido.`,
    (c) => `Con una propuesta ${c.mentalityLabel}, el equipo dominó los tramos clave del partido.`,
    (c) => `La lectura táctica ${c.mentalityLabel} del cuerpo técnico se tradujo en resultado.`,
    (c) => `Aun con una idea ${c.mentalityLabel}, hubo pasajes donde el funcionamiento puede ajustarse.`,
  ],
  draw: [
    (c) => `El planteo ${c.mentalityLabel} no alcanzó para quebrar a un rival que se replegó bien.`,
    (c) => `Con una idea ${c.mentalityLabel}, el equipo generó, pero le faltó puntería para llevarse los tres puntos.`,
    (c) => `Un partido parejo, en el que la propuesta ${c.mentalityLabel} no logró inclinar la balanza.`,
  ],
  loss: [
    (c) => `El planteo ${c.mentalityLabel} quedó expuesto ante un rival más efectivo.`,
    (c) => `Con una idea ${c.mentalityLabel}, el equipo sufrió para sostener el funcionamiento durante los 90 minutos.`,
    (c) => `La propuesta ${c.mentalityLabel} no logró contener a ${c.opponentName} en los momentos decisivos.`,
  ],
};

const MATCH_CLOSERS = {
  win: [
    () => `Un resultado que suma confianza de cara a lo que viene.`,
    () => `Hay que ver si el equipo puede sostener este nivel contra rivales de más jerarquía.`,
    () => `Un paso adelante en la temporada, aunque el margen de mejora sigue ahí.`,
  ],
  draw: [
    () => `En una temporada larga, sumar de a uno también cuenta.`,
    () => `Queda la sensación de que el partido daba para más.`,
    () => `Ni para exigir demasiado ni para dramatizar: un resultado neutro.`,
  ],
  loss: [
    () => `Un resultado que obliga a corregir antes del próximo compromiso.`,
    () => `La presión sobre el cuerpo técnico puede subir si esto se repite.`,
    () => `Hay que ver la reacción del plantel en el próximo partido.`,
  ],
};

// Observaciones de dato puntual del partido (goleador propio, expulsión):
// cada una se evalua segun el contexto disponible y solo entra al analisis si
// aplica, para que el texto varíe ademas segun lo que realmente paso en la
// cancha (no solo segun el resultado).
function buildStatObservations(ctx) {
  const obs = [];
  if (ctx.ownScorers && ctx.ownScorers.length) {
    const names = [...new Set(ctx.ownScorers)];
    obs.push(
      names.length === 1
        ? `${names[0]} fue la figura ofensiva del partido.`
        : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]} se repartieron los goles.`
    );
  }
  if (ctx.ownRedCards && ctx.ownRedCards.length) {
    obs.push(
      `La expulsión de ${ctx.ownRedCards[0]} complicó el funcionamiento del equipo en cancha.`
    );
  }
  if (ctx.margin >= 3 && ctx.resultTag === 'win') {
    obs.push(`La diferencia en el marcador habla de una superioridad clara durante buena parte del partido.`);
  }
  if (ctx.margin >= 3 && ctx.resultTag === 'loss') {
    obs.push(`La goleada en contra deja preguntas sobre el funcionamiento defensivo del equipo.`);
  }
  return obs;
}

function buildMatchAnalysis(ctx) {
  const opener = pick(MATCH_OPENERS[ctx.resultTag])(ctx);
  const tactical = pick(MATCH_TACTICAL_NOTES[ctx.resultTag])(ctx);
  const closer = pick(MATCH_CLOSERS[ctx.resultTag])(ctx);
  const statObs = buildStatObservations(ctx);
  const parts = [opener, tactical];
  if (statObs.length && chance(0.75)) parts.push(pick(statObs));
  parts.push(closer);
  return parts.join(' ');
}

// Genera y persiste el analisis de un partido del club que dirige el usuario
// (nunca para partidos entre rivales IA - solo es relevante para el club
// gestionado).
async function recordMatchComment(db, { seasonYear, clubName, opponentName, isHome, forGoals, againstGoals, mentality, matchLabel, ownScorers, ownRedCards }) {
  const resultTag = forGoals > againstGoals ? 'win' : forGoals < againstGoals ? 'loss' : 'draw';
  const mentalityLabel = MENTALITY_LABEL[mentality] || 'equilibrado';
  const margin = Math.abs(forGoals - againstGoals);
  const ctx = { opponentName, forGoals, againstGoals, resultTag, isHome, mentalityLabel, margin, ownScorers, ownRedCards };

  const analysisText = buildMatchAnalysis(ctx);
  const headline = `${clubName} ${forGoals}-${againstGoals} ${opponentName}${matchLabel ? ` · ${matchLabel}` : ''}`;

  await insertComment(db, { seasonYear, kind: 'partido', headline, analysisText });
}

// --- Previa de clasico ------------------------------------------------------
// Declaraciones ficticias generadas por la IA de analisis antes de un clasico
// (ver RIVALRIES en career-events.js) - no son citas reales de ningun
// jugador ni dirigente, siempre atribuidas de forma generica (el entorno, el
// plantel, la dirigencia) y cubiertas por el mismo DISCLAIMER del resto del
// panel. Varian de partido a partido combinando bloques independientes para
// que la previa de cada clasico no se sienta siempre igual.
const CLASICO_HOME_LINES = [
  (c) => `Desde ${c.homeName} no bajan el perfil: "Este es nuestro clásico y lo vamos a hacer respetar en la cancha", trascendió en la semana.`,
  (c) => `En ${c.homeName} llegan con el ánimo arriba y prometen no dejar pasar ni una frente a ${c.awayName}.`,
  (c) => `El clima en ${c.homeName} es de pura confianza: hablan de hacer sentir la localía ante ${c.awayName}.`,
  (c) => `${c.homeName} llega picado al clásico: en la interna del plantel circularon frases calientes apuntando a ${c.awayName}.`,
  (c) => `Desde ${c.homeName} avisan que van a salir con todo desde el arranque para no darle respiro a ${c.awayName}.`,
];
const CLASICO_AWAY_LINES = [
  (c) => `Desde ${c.awayName} no se quedan atrás y responden que van a "callar bocas" en la cancha de ${c.homeName}.`,
  (c) => `En ${c.awayName} restan importancia a las declaraciones rivales y avisan que el historial reciente los respalda.`,
  (c) => `${c.awayName} contesta con la misma moneda: aseguran que van a imponer condiciones desde el primer minuto.`,
  (c) => `Desde ${c.awayName} piden bajar la pelota al piso, aunque reconocen que el ambiente ya está caliente para el cruce.`,
  (c) => `En ${c.awayName} se cansaron de las provocaciones y prometen responder únicamente con goles.`,
];
const CLASICO_CLOSERS = [
  () => 'La previa ya está al rojo vivo y se espera un ambiente a pleno en las tribunas.',
  () => 'Con las frases cruzadas de la semana, todo indica que el partido va a ser tan áspero como siempre.',
  () => 'El historial de roces entre ambos hace temer un partido caliente, con el árbitro vigilando de cerca cada entrada fuerte.',
  () => 'La previa promete, y ya se habla de un dispositivo de seguridad reforzado para el día del partido.',
  () => 'Entre la gente ya no se habla de otra cosa: el clásico lo tiñe todo esta semana.',
];

function buildClasicoPreview(ctx) {
  return `${pick(CLASICO_HOME_LINES)(ctx)} ${pick(CLASICO_AWAY_LINES)(ctx)} ${pick(CLASICO_CLOSERS)()}`;
}

async function recordClasicoPreview(db, { seasonYear, homeName, awayName }) {
  const ctx = { homeName, awayName };
  const analysisText = buildClasicoPreview(ctx);
  const headline = `🔥 Previa del clásico: ${homeName} vs ${awayName}`;
  await insertComment(db, { seasonYear, kind: 'partido', headline, analysisText });
}

// Se dispara una sola vez por partido, al arrancar un clasico que incluye al
// club que dirige el usuario (ver startMatch en live-match.js). Aislado con
// try/catch: un fallo generando la previa nunca debe impedir que el partido
// arranque.
async function onClasicoPreviewMedia(db, seasonYear, homeClubId, awayClubId, homeName, awayName, career) {
  career = career !== undefined ? career : await boardModule().getCareer(db);
  if (!career || career.status !== 'activo' || !career.club_id) return;
  if (career.club_id !== homeClubId && career.club_id !== awayClubId) return;
  try {
    await recordClasicoPreview(db, { seasonYear, homeName, awayName });
  } catch (err) {
    console.error('media onClasicoPreviewMedia failed:', err);
  }
}

// --- Analisis de fichaje ---------------------------------------------------
const SIGNING_LINES = [
  (c) => `${c.clubName} suma a ${c.playerName}${c.position ? ` para reforzar ${c.position.toLowerCase()}` : ''} por ${c.fee}.`,
  (c) => `Movimiento de mercado: llega ${c.playerName} a ${c.clubName} por ${c.fee}.`,
  (c) => `Incorporación confirmada: ${c.playerName} refuerza el plantel de ${c.clubName} por ${c.fee}.`,
];
const SIGNING_VERDICTS = [
  () => `Habrá que ver cómo se adapta al funcionamiento del equipo.`,
  () => `Un movimiento que le da más variantes al entrenador de cara a la temporada.`,
  () => `El dato del valor de la operación sugiere una apuesta importante de la dirigencia.`,
  () => `Queda por ver si la competencia interna que genera termina rindiendo en la cancha.`,
];

function buildSigningAnalysis(ctx) {
  return `${pick(SIGNING_LINES)(ctx)} ${pick(SIGNING_VERDICTS)(ctx)}`;
}

async function recordSigningComment(db, { seasonYear, clubName, playerName, position, fee }) {
  const ctx = { clubName, playerName, position, fee: fee || 'un monto reservado' };
  const analysisText = buildSigningAnalysis(ctx);
  const headline = `${clubName} ficha a ${playerName}`;
  await insertComment(db, { seasonYear, kind: 'fichaje', headline, analysisText });
}

// Reutiliza las columnas borghi_text/tezanos_text de cuando el panel era un
// debate a dos voces (ver schema.sql): el analisis unico de la IA va en
// borghi_text y tezanos_text queda vacio, para no tener que migrar guardados
// viejos solo por un cambio de formato de presentacion.
async function insertComment(db, { seasonYear, kind, headline, analysisText }) {
  await db.prepare(
    `INSERT INTO media_comments (season_year, kind, headline, borghi_text, tezanos_text, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(seasonYear, kind, headline, analysisText, '');
}

// Partido terminado: solo genera analisis si el club gestionado jugo este
// partido (aislado - nunca debe poder romper el registro de un partido).
async function onMatchFinishedMedia(db, seasonYear, homeClubId, awayClubId, result, matchLabel, career) {
  career = career !== undefined ? career : await boardModule().getCareer(db);
  if (!career || career.status !== 'activo' || !career.club_id) return;
  if (career.club_id !== homeClubId && career.club_id !== awayClubId) return;
  // El analisis no se genera en cada partido: solo a veces, como pasaria en
  // un programa real que no cubre absolutamente todos los partidos.
  if (!chance(0.65)) return;

  const isHome = career.club_id === homeClubId;
  const forGoals = isHome ? result.homeGoals : result.awayGoals;
  const againstGoals = isHome ? result.awayGoals : result.homeGoals;
  const opponentClubId = isHome ? awayClubId : homeClubId;
  const clubRow = await db.prepare('SELECT name FROM clubs WHERE id = ?').get(career.club_id);
  const clubName = clubRow.name;
  const opponentRow = await db.prepare('SELECT name FROM clubs WHERE id = ?').get(opponentClubId);
  const opponentName = (opponentRow || {}).name || 'el rival';
  const tactics = await db.prepare('SELECT pref_mentality FROM clubs WHERE id = ?').get(career.club_id);

  const ownScorers = ((isHome ? result.events.homeScorers : result.events.awayScorers) || []).map((s) => s.scorer.full_name);
  const ownRedCards = (result.events.cards || [])
    .filter((c) => c.type === 'roja' && c.player.club_id === career.club_id)
    .map((c) => c.player.full_name);

  try {
    await recordMatchComment(db, {
      seasonYear,
      clubName,
      opponentName,
      isHome,
      forGoals,
      againstGoals,
      mentality: tactics ? tactics.pref_mentality : null,
      matchLabel,
      ownScorers,
      ownRedCards,
    });
  } catch (err) {
    console.error('media onMatchFinishedMedia failed:', err);
  }
}

// Fichaje completado para el club gestionado (llamado desde las rutas de
// mercado, que ya actuan siempre sobre status.clubId = career.club_id).
async function onSigningCompletedMedia(db, seasonYear, clubId, playerId) {
  try {
    const career = await boardModule().getCareer(db);
    if (!career || career.club_id !== clubId) return;
    const player = await db.prepare('SELECT full_name, position FROM players WHERE id = ?').get(playerId);
    if (!player) return;
    const clubRow = await db.prepare('SELECT name FROM clubs WHERE id = ?').get(clubId);
    const clubName = clubRow.name;
    const transfer = await db
      .prepare('SELECT fee_text FROM transfers WHERE player_id = ? AND to_club_id = ? ORDER BY id DESC LIMIT 1')
      .get(playerId, clubId);
    await recordSigningComment(db, {
      seasonYear,
      clubName,
      playerName: player.full_name,
      position: player.position,
      fee: transfer ? transfer.fee_text : null,
    });
  } catch (err) {
    console.error('media onSigningCompletedMedia failed:', err);
  }
}

async function getComments(db, limit) {
  const rows = await db.prepare('SELECT * FROM media_comments ORDER BY id DESC LIMIT ?').all(limit || 30);
  return rows.map((row) => ({
    id: row.id,
    season_year: row.season_year,
    kind: row.kind,
    headline: row.headline,
    analysis_text: row.borghi_text,
    created_at: row.created_at,
    disclaimer: DISCLAIMER,
  }));
}

module.exports = {
  PERSONAS,
  DISCLAIMER,
  listPersonas,
  onMatchFinishedMedia,
  onSigningCompletedMedia,
  onClasicoPreviewMedia,
  getComments,
};
