// Panel de MEDIOS: analisis generado por una IA propia de la simulacion
// sobre los partidos y fichajes del club que dirige el usuario. Todo el texto
// viene del backend (src/engine/media.js), ya generado por plantillas de la
// simulacion y siempre acompañado de su aviso de "analisis ficticio" - este
// archivo solo se encarga de mostrarlo en pantalla.

const MEDIOS_KIND_LABEL = { partido: '⚽ Partido', fichaje: '🖊️ Fichaje' };

function mediosCommentCardHtml(comment, analista) {
  return `
    <div class="medios-card">
      <div class="medios-card-header">
        <span class="medios-kind-badge">${MEDIOS_KIND_LABEL[comment.kind] || comment.kind}</span>
        <span class="medios-headline">${escapeHtml(comment.headline)}</span>
      </div>
      <div class="medios-analysis">
        <img class="medios-photo" src="medios/${escapeHtml(analista.photo.split('/').pop())}" alt="${escapeHtml(analista.name)}"
             onerror="this.src='';this.classList.add('medios-photo--missing')">
        <div class="medios-analysis-body">
          <div class="medios-take-name">${escapeHtml(analista.name)}</div>
          <div class="medios-take-role">${escapeHtml(analista.role)}</div>
          <p class="medios-take-text">${escapeHtml(comment.analysis_text)}</p>
        </div>
      </div>
      <div class="medios-disclaimer">⚠️ ${escapeHtml(comment.disclaimer)}</div>
    </div>`;
}

async function renderMediosView() {
  mainView.innerHTML = '<div class="empty-state">Cargando…</div>';
  try {
    const data = await api('/media');
    const analista = data.personas[0];

    const header = `
      <div class="view-header">
        <div>
          <h1>📺 Medios</h1>
          <div class="sub">Análisis de ${escapeHtml(analista.name)}</div>
        </div>
      </div>
      <div class="medios-disclaimer medios-disclaimer--top">
        Este panel es un segmento ficticio de la simulación Pichanga 2026. El análisis que se muestra aquí
        lo genera una IA interna del juego a partir de los resultados, fichajes y decisiones de tu carrera;
        no es una nota periodística real.
      </div>`;

    if (!data.comments.length) {
      mainView.innerHTML = `${header}<div class="empty-state">Todavía no hay análisis. Juega algunos partidos o
        cierra algún fichaje para que la IA tenga algo de qué hablar.</div>`;
      return;
    }

    mainView.innerHTML = `${header}
      <div class="medios-feed">
        ${data.comments.map((c) => mediosCommentCardHtml(c, analista)).join('')}
      </div>`;
  } catch (e) {
    mainView.innerHTML = `<div class="empty-state">Error al cargar Medios: ${escapeHtml(e.message)}</div>`;
  }
}
