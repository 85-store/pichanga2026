// Panel de HISTORIAL: record de tu cargo actual como entrenador (liga, copas
// nacionales y amistosos), record especifico contra rivales historicos
// (clasicos) y el vitrinero de titulos ganados con este club. Todo viene
// calculado en el backend (src/engine/career-stats.js) a partir de los
// partidos ya jugados desde que arrancaste este cargo.

function statTileHtml(label, value, sub) {
  return `
    <div class="stat-tile">
      <div class="stat-tile-value">${value}</div>
      <div class="stat-tile-label">${escapeHtml(label)}</div>
      ${sub ? `<div class="stat-tile-sub">${escapeHtml(sub)}</div>` : ''}
    </div>`;
}

function winPct(record) {
  if (!record.played) return 0;
  return Math.round((record.won / record.played) * 100);
}

function recordRowHtml(label, record) {
  return `
    <div class="record-row">
      <div class="record-row-label">${escapeHtml(label)}</div>
      <div class="record-row-bar">
        <span class="record-seg record-seg--win" style="flex:${record.won || 0.0001}" title="${record.won} ganados"></span>
        <span class="record-seg record-seg--draw" style="flex:${record.drawn || 0.0001}" title="${record.drawn} empatados"></span>
        <span class="record-seg record-seg--loss" style="flex:${record.lost || 0.0001}" title="${record.lost} perdidos"></span>
      </div>
      <div class="record-row-detail">${record.won}G ${record.drawn}E ${record.lost}P · ${record.goalsFor}-${record.goalsAgainst}</div>
    </div>`;
}

async function renderHistorialView() {
  mainView.innerHTML = '<div class="empty-state">Cargando…</div>';
  try {
    const stats = await api('/career/stats');
    if (!stats) {
      mainView.innerHTML = '<div class="empty-state">Todavía no tienes un club a cargo.</div>';
      return;
    }

    const header = `
      <div class="view-header">
        <div><h1>📊 Historial</h1><div class="sub">Tu carrera al mando desde la temporada ${stats.hiredSeason}</div></div>
      </div>`;

    const tiles = `
      <div class="stat-tile-grid">
        ${statTileHtml('Partidos dirigidos', stats.overall.played)}
        ${statTileHtml('% de victorias', `${winPct(stats.overall)}%`)}
        ${statTileHtml('Récord general', `${stats.overall.won}-${stats.overall.drawn}-${stats.overall.lost}`, 'G-E-P')}
        ${statTileHtml('Diferencia de gol', stats.overall.goalsFor - stats.overall.goalsAgainst, `${stats.overall.goalsFor} a favor, ${stats.overall.goalsAgainst} en contra`)}
      </div>`;

    const byCompHtml = stats.byCompetition
      .filter((c) => c.played > 0)
      .map((c) => recordRowHtml(c.label, c))
      .join('');

    const RESULT_TAG_LABEL = { win: 'G', draw: 'E', loss: 'P' };
    const clasicoMatchRowHtml = (m) => `
      <div class="clasico-match-row clasico-match-row--${m.resultTag}">
        <span class="clasico-match-result">${RESULT_TAG_LABEL[m.resultTag]}</span>
        <span class="clasico-match-rival">vs ${escapeHtml(m.rivalName)} ${m.isHome ? '(Local)' : '(Visita)'}</span>
        <span class="clasico-match-score">${m.goalsFor}-${m.goalsAgainst}</span>
        <span class="clasico-match-meta">${escapeHtml(m.competition)} · ${escapeHtml(m.roundLabel)} · ${m.seasonYear}</span>
      </div>`;

    const clasicoSection = stats.clasico.played
      ? `
      <div class="division-title">🔥 Record en clásicos</div>
      ${recordRowHtml('Clásicos', stats.clasico)}
      <div class="clasico-match-list">
        ${stats.clasicoMatches.map(clasicoMatchRowHtml).join('')}
      </div>`
      : `<div class="division-title">🔥 Record en clásicos</div><div class="empty-state">Todavía no has jugado un clásico en este cargo.</div>`;

    const friendliesSection = stats.friendlies.played
      ? `<div class="division-title">🤝 Amistosos</div>${recordRowHtml('Amistosos', stats.friendlies)}`
      : '';

    const titlesSection = stats.titles.length
      ? `
      <div class="division-title">🏆 Títulos ganados</div>
      <div class="titles-case">
        ${stats.titles
          .map((t) => `<div class="title-chip">🏆 ${escapeHtml(t.title_name)}${t.count > 1 ? ` ×${t.count}` : ''}</div>`)
          .join('')}
      </div>`
      : `<div class="division-title">🏆 Títulos ganados</div><div class="empty-state">Todavía no ganaste nada con este club. ¡Dale tiempo!</div>`;

    mainView.innerHTML = `
      ${header}
      ${tiles}
      <div class="division-title">Por competición</div>
      ${byCompHtml || '<div class="empty-state">Todavía no has jugado partidos oficiales en este cargo.</div>'}
      ${clasicoSection}
      ${friendliesSection}
      ${titlesSection}
    `;
  } catch (e) {
    mainView.innerHTML = `<div class="empty-state">Error al cargar Historial: ${escapeHtml(e.message)}</div>`;
  }
}
