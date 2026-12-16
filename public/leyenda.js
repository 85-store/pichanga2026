// Modo LEYENDA: carrera de un jugador (no del DT), temporadas rapidas
// resueltas por decision. Vista independiente del resto del juego - solo
// consume /api/legend/* (ver src/engine/player-legend.js).

const LEYENDA_POSITIONS = ['Portero', 'Defensa', 'Mediocampista', 'Delantero'];

function leyendaStartFormHtml(clubs) {
  const options = clubs
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.division)})</option>`)
    .join('');
  const posOptions = LEYENDA_POSITIONS.map((p) => `<option value="${p}">${p}</option>`).join('');
  return `
    <div class="leyenda-card">
      <h2>🎖️ Empezar carrera de Leyenda</h2>
      <p class="sub">Crea tu jugador y vive su carrera temporada a temporada: estadísticas, nivel, títulos y
        ofertas de otros clubes, todo resumido sin tener que jugar partido a partido.</p>
      <form id="leyenda-start-form" class="leyenda-form">
        <label>Nombre del jugador
          <input type="text" name="fullName" maxlength="60" required placeholder="Ej: Diego Fuentes">
        </label>
        <label>Posición
          <select name="position">${posOptions}</select>
        </label>
        <label>Club donde empiezas
          <select name="clubId">${options}</select>
        </label>
        <button type="submit" class="sim-btn">Empezar carrera</button>
      </form>
    </div>`;
}

function leyendaStatsRowHtml(legend) {
  return `
    <div class="leyenda-stats-grid">
      <div class="leyenda-stat"><span class="leyenda-stat-label">Edad</span><span class="leyenda-stat-value">${legend.age}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Nivel</span><span class="leyenda-stat-value">${legend.overall}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Temporadas</span><span class="leyenda-stat-value">${legend.season_number}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Goles</span><span class="leyenda-stat-value">${legend.career_goals}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Asistencias</span><span class="leyenda-stat-value">${legend.career_assists}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Partidos</span><span class="leyenda-stat-value">${legend.career_apps}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Títulos</span><span class="leyenda-stat-value">${legend.titles_count}</span></div>
      <div class="leyenda-stat"><span class="leyenda-stat-label">Reputación</span><span class="leyenda-stat-value">${legend.reputation}</span></div>
    </div>`;
}

function leyendaOfferHtml(pendingOfferClub) {
  if (!pendingOfferClub) return '';
  return `
    <div class="leyenda-offer">
      <strong>📨 Oferta de ${escapeHtml(pendingOfferClub.name)}</strong>
      <p class="sub">Quieren contratarte. ¿Aceptas el pase?</p>
      <div class="leyenda-offer-actions">
        <button class="sim-btn" id="leyenda-offer-accept">Aceptar</button>
        <button class="sim-btn secondary" id="leyenda-offer-decline">Rechazar</button>
      </div>
    </div>`;
}

function leyendaLogItemHtml(entry) {
  return `
    <div class="leyenda-log-item">
      <div class="leyenda-log-header">
        <span>Temporada ${entry.season_number} · ${escapeHtml(entry.club_name)} · ${entry.age} años</span>
        ${entry.title_won ? `<span class="leyenda-title-badge">🏆 ${escapeHtml(entry.title_won)}</span>` : ''}
      </div>
      <p class="leyenda-log-summary">${escapeHtml(entry.summary)}</p>
    </div>`;
}

function leyendaActiveViewHtml(data) {
  const retired = data.legend.status === 'retirado';
  return `
    <div class="leyenda-card">
      <h2>🎖️ ${escapeHtml(data.legend.full_name)}</h2>
      <p class="sub">${escapeHtml(data.legend.position)} · ${data.club ? escapeHtml(data.club.name) : 'Sin club'}${retired ? ' · Retirado' : ''}</p>
      ${leyendaStatsRowHtml(data.legend)}
      ${leyendaOfferHtml(data.pendingOfferClub)}
      ${
        retired
          ? `<div class="leyenda-retired-note">Tu jugador se retiró en la temporada ${data.legend.retired_season}. Empieza una carrera nueva abajo si quieres seguir jugando.</div>`
          : data.pendingOfferClub
            ? ''
            : `<button class="sim-btn" id="leyenda-simulate-btn">Simular temporada ⚽</button>`
      }
    </div>
    <div class="leyenda-card">
      <h3>Historial de temporadas</h3>
      ${data.log.length ? data.log.map(leyendaLogItemHtml).join('') : '<p class="sub">Todavía no hay temporadas jugadas.</p>'}
    </div>`;
}

async function renderLeyendaView() {
  mainView.innerHTML = '<div class="empty-state">Cargando…</div>';
  try {
    const data = await api('/legend');
    const header = `
      <div class="view-header">
        <div>
          <h1>🎖️ Leyenda</h1>
          <div class="sub">Modo carrera de jugador: decisiones rápidas, temporada a temporada.</div>
        </div>
      </div>`;

    if (!data.legend || data.legend.status === 'retirado') {
      await renderLeyendaStartForm(header, data.legend ? leyendaActiveViewHtml(data) : '');
      return;
    }

    mainView.innerHTML = `${header}${leyendaActiveViewHtml(data)}`;
    wireLeyendaActiveView(data);
  } catch (e) {
    mainView.innerHTML = `<div class="empty-state">Error al cargar Leyenda: ${escapeHtml(e.message)}</div>`;
  }
}

// Formulario para empezar una carrera nueva: se usa tanto cuando todavia no
// hay ninguna (data.legend == null) como despues de un retiro, mostrando el
// resumen de la carrera anterior arriba del formulario para no perderlo de
// vista antes de empezar de nuevo.
async function renderLeyendaStartForm(header, previousCareerHtml) {
  const clubs = await api('/clubs');
  mainView.innerHTML = `${header}${previousCareerHtml}${leyendaStartFormHtml(clubs)}`;
  wireLeyendaStartForm();
}

function wireLeyendaStartForm() {
  const form = document.getElementById('leyenda-start-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      await api('/legend/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fd.get('fullName'),
          position: fd.get('position'),
          clubId: fd.get('clubId'),
        }),
      });
      renderLeyendaView();
    } catch (err) {
      alert('Error al empezar la carrera: ' + err.message);
      submitBtn.disabled = false;
    }
  });
}

function wireLeyendaActiveView(data) {
  const simBtn = document.getElementById('leyenda-simulate-btn');
  if (simBtn) {
    simBtn.addEventListener('click', async () => {
      simBtn.disabled = true;
      try {
        await api('/legend/simulate-season', { method: 'POST' });
        renderLeyendaView();
      } catch (err) {
        alert('Error al simular la temporada: ' + err.message);
        simBtn.disabled = false;
      }
    });
  }

  const acceptBtn = document.getElementById('leyenda-offer-accept');
  if (acceptBtn) {
    acceptBtn.addEventListener('click', async () => {
      acceptBtn.disabled = true;
      try {
        await api('/legend/offer/respond', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accept: true }),
        });
        renderLeyendaView();
      } catch (err) {
        alert('Error al responder la oferta: ' + err.message);
        acceptBtn.disabled = false;
      }
    });
  }

  const declineBtn = document.getElementById('leyenda-offer-decline');
  if (declineBtn) {
    declineBtn.addEventListener('click', async () => {
      declineBtn.disabled = true;
      try {
        await api('/legend/offer/respond', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accept: false }),
        });
        renderLeyendaView();
      } catch (err) {
        alert('Error al responder la oferta: ' + err.message);
        declineBtn.disabled = false;
      }
    });
  }
}
