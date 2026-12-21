/**
 * Aura Hotel - Frontend Unificado de Microservicios
 * Consumo centralizado a través del API Gateway (:8000) con cabecera X-API-KEY
 */

const GATEWAY_URL =
  window.location.protocol !== 'file:' && ['5000', '80', '443', ''].includes(window.location.port)
    ? ''
    : 'http://localhost:8000';
const GATEWAY_API_KEY = 'clave2026';

const API = {
  habitaciones: GATEWAY_URL,
  huespedes: GATEWAY_URL,
  alquileres: GATEWAY_URL,
  notificaciones: GATEWAY_URL
};

function isStaffRole() {
  const role = state.jwtUser && state.jwtUser.role;
  return role === 'admin' || role === 'recepcionista';
}

function isClienteRole() {
  return Boolean(state.jwtUser && state.jwtUser.role === 'cliente');
}

async function apiFetch(url, options = {}) {
  const headers = {
    ...(options.headers || {}),
    'X-API-KEY': GATEWAY_API_KEY
  };
  if (state.jwtToken) {
    headers['Authorization'] = `Bearer ${state.jwtToken}`;
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && state.jwtToken) {
    limpiarSesionLocal();
    applyRoleUI('/login', true);
    showToast('Tu sesión ha expirado o fue cerrada. Inicia sesión nuevamente.', 'error');
  }
  return res;
}

function limpiarSesionLocal() {
  state.jwtToken = null;
  state.jwtUser = null;
  sessionStorage.removeItem('aura_jwt_token');
  sessionStorage.removeItem('aura_jwt_user');
  updateUserUI();
}

const CLIENT_ROUTES = {
  '/habitaciones': 'habitaciones',
  '/mis-reservas': 'alquileres',
  '/notificaciones': 'automatizaciones'
};

const STAFF_ROUTES = {
  '/admin/dashboard': 'dashboard',
  '/admin/alquileres': 'alquileres',
  '/admin/habitaciones': 'habitaciones',
  '/admin/huespedes': 'huespedes',
  '/admin/automatizaciones': 'automatizaciones'
};

function getRouteForTab(tabId) {
  if (isClienteRole()) {
    const entry = Object.entries(CLIENT_ROUTES).find(([, t]) => t === tabId);
    return entry ? entry[0] : '/habitaciones';
  }
  const entry = Object.entries(STAFF_ROUTES).find(([, t]) => t === tabId);
  return entry ? entry[0] : '/admin/dashboard';
}

function getTabForPath(pathname) {
  if (isClienteRole()) {
    return CLIENT_ROUTES[pathname] || 'habitaciones';
  }
  return STAFF_ROUTES[pathname] || 'dashboard';
}

// Global State Cache
let state = {
  habitaciones: [],
  huespedes: [],
  alquileres: [],
  alquileresFiltrados: null,
  filtroHabitaciones: 'todas',
  filtroAlquileres: 'todos',
  busquedaAlquilerHuesped: '',
  soloHuespedesActivos: true,
  busquedaHuesped: '',
  jwtToken: sessionStorage.getItem('aura_jwt_token') || null,
  jwtUser: JSON.parse(sessionStorage.getItem('aura_jwt_user') || 'null')
};

let debounceAlquilerSearch = null;

// ==========================================
// Initializer & Event Listeners
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  initNavigation();
  initFormCalculations();
  initForms();
  initFilters();
  updateUserUI();
  applyRoleUI(window.location.pathname, true);

  window.addEventListener('popstate', () => {
    applyRoleUI(window.location.pathname, false);
  });

  if (state.jwtToken) {
    refreshAll();
  }

  // Periodic background health check (solo para admin/recepcionista)
  setInterval(() => {
    if (state.jwtToken && isStaffRole()) {
      checkAllServicesHealth(false);
    }
  }, 15000);
});

function initNavigation() {
  document.querySelectorAll('.nav-item').forEach(button => {
    button.addEventListener('click', () => {
      const tab = button.dataset.tab;
      switchTab(tab, true);
    });
  });

  document.getElementById('btn-refresh-all').addEventListener('click', () => {
    const btn = document.getElementById('btn-refresh-all');
    btn.style.transform = 'rotate(360deg)';
    btn.style.transition = 'transform 0.5s ease';
    refreshAll().then(() => {
      setTimeout(() => { btn.style.transform = 'none'; btn.style.transition = 'none'; }, 500);
    });
  });
}

function switchTab(tabId, updateHistory = false) {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  document.querySelectorAll('.content-view').forEach(view => {
    view.classList.toggle('active', view.id === `view-${tabId}`);
  });

  if (updateHistory && state.jwtToken) {
    const targetPath = getRouteForTab(tabId);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ tabId }, '', targetPath);
    }
  }

  const titles = {
    dashboard: { title: 'Dashboard General', subtitle: 'Monitoreo y gestión integral del hotel' },
    alquileres: {
      title: isClienteRole() ? 'Mis Reservas' : 'Gestión de Alquileres',
      subtitle: isClienteRole() ? 'Consulta tus estadías activas o cancela una reserva vigente' : 'Control central de contratos y estadías'
    },
    habitaciones: {
      title: isClienteRole() ? 'Habitaciones Disponibles' : 'Catálogo de Habitaciones',
      subtitle: isClienteRole() ? 'Elige una habitación disponible y reserva al instante' : 'Administración de catálogo, tarifas y disponibilidad'
    },
    huespedes: { title: 'Directorio de Huéspedes', subtitle: 'Directorio de clientes y registro de pasajeros' },
    automatizaciones: {
      title: isClienteRole() ? 'Mis Notificaciones' : 'Automatizaciones del Sistema',
      subtitle: isClienteRole() ? 'Avisos sobre tus reservas y salidas' : 'Cierre automático de vencimientos, sesiones y avisos generados'
    }
  };

  if (titles[tabId]) {
    document.getElementById('view-title').textContent = titles[tabId].title;
    document.getElementById('view-subtitle').textContent = titles[tabId].subtitle;
  }
}

function applyRoleUI(requestedPath = window.location.pathname, replaceUrl = false) {
  const loggedIn = Boolean(state.jwtToken && state.jwtUser);
  const loginScreen = document.getElementById('login-screen');
  const appShell = document.getElementById('app-shell');

  if (!loggedIn) {
    if (loginScreen) loginScreen.classList.add('active');
    if (appShell) appShell.style.display = 'none';
    if (window.location.pathname !== '/login') {
      const method = replaceUrl ? 'replaceState' : 'pushState';
      window.history[method]({}, '', '/login');
    }
    return;
  }

  if (loginScreen) loginScreen.classList.remove('active');
  if (appShell) appShell.style.display = 'flex';

  const staff = isStaffRole();
  const cliente = isClienteRole();

  const navDashboard = document.getElementById('nav-dashboard');
  const navAlquileres = document.getElementById('nav-alquileres');
  const navAlquileresLabel = document.getElementById('nav-alquileres-label');
  const navHabitaciones = document.getElementById('nav-habitaciones');
  const navHabitacionesLabel = document.getElementById('nav-habitaciones-label');
  const navHuespedes = document.getElementById('nav-huespedes');
  const navAuto = document.getElementById('nav-automatizaciones');
  const navAutoLabel = document.getElementById('nav-automatizaciones-label');
  const brandSubtitle = document.getElementById('brand-subtitle');
  const pills = document.getElementById('header-service-pills');
  const btnNuevaHab = document.getElementById('btn-nueva-habitacion');
  const btnNuevoAlq = document.querySelector('#view-alquileres .btn-primary');
  const searchAlqBox = document.querySelector('#view-alquileres .search-box');
  const habFilterGroup = document.getElementById('hab-filter-group');
  const adminAutoCards = document.getElementById('admin-automation-cards');
  const tituloNotif = document.getElementById('titulo-notificaciones-kafka');

  if (navDashboard) navDashboard.style.display = staff ? 'flex' : 'none';
  if (navHuespedes) navHuespedes.style.display = staff ? 'flex' : 'none';
  if (navAlquileres) navAlquileres.style.display = 'flex';
  if (navHabitaciones) navHabitaciones.style.display = 'flex';
  if (navAuto) navAuto.style.display = 'flex';
  if (pills) pills.style.display = staff ? 'flex' : 'none';
  if (btnNuevaHab) btnNuevaHab.style.display = staff ? 'inline-flex' : 'none';
  if (btnNuevoAlq) {
    btnNuevoAlq.style.display = 'inline-flex';
    btnNuevoAlq.innerHTML = cliente
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Nueva Reserva'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Nuevo Alquiler';
  }
  if (searchAlqBox) searchAlqBox.style.display = staff ? 'flex' : 'none';
  if (habFilterGroup) habFilterGroup.style.display = staff ? 'flex' : 'none';
  if (adminAutoCards) adminAutoCards.style.display = staff ? 'grid' : 'none';
  if (brandSubtitle) brandSubtitle.textContent = cliente ? 'Portal de Huésped' : 'Panel de Administración';
  if (navAlquileresLabel) navAlquileresLabel.textContent = cliente ? 'Mis Reservas' : 'Alquileres';
  if (navHabitacionesLabel) navHabitacionesLabel.textContent = cliente ? 'Habitaciones' : 'Habitaciones';
  if (navAutoLabel) navAutoLabel.textContent = cliente ? 'Mis Notificaciones' : 'Automatizaciones';
  if (tituloNotif) {
    tituloNotif.textContent = cliente
      ? 'Historial de Avisos sobre tus Estadías'
      : 'Notificaciones y Eventos Automáticos';
  }

  state.filtroHabitaciones = cliente ? 'Disponible' : 'todas';

  const targetTab = getTabForPath(requestedPath);
  const resolvedRoute = getRouteForTab(targetTab);
  switchTab(targetTab, false);
  if (window.location.pathname !== resolvedRoute) {
    const method = replaceUrl ? 'replaceState' : 'pushState';
    window.history[method]({ tabId: targetTab }, '', resolvedRoute);
  }
}

// ==========================================
// Toast System
// ==========================================
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  
  const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : 'ℹ';
  toast.innerHTML = `<span style="font-weight:bold">${icon}</span> <span>${message}</span>`;
  
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ==========================================
// Health Monitoring
// ==========================================
async function checkServiceHealth(name, url, pillId, statusId, pingId) {
  const start = performance.now();
  const pill = document.getElementById(pillId);
  const statusElem = document.getElementById(statusId);
  const pingElem = pingId ? document.getElementById(pingId) : null;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await apiFetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    const latency = Math.round(performance.now() - start);
    let isOnline = res.ok || res.status < 500;
    if (res.ok) {
      try {
        const body = await res.clone().json();
        if (body && typeof body.status === 'string') {
          isOnline = body.status.toUpperCase() === 'ONLINE' || body.status.toUpperCase() === 'UP' || body.status.toLowerCase() === 'ok';
        }
      } catch (_) {}
    }

    if (isOnline) {
      if (pill) { pill.className = 'status-pill online'; }
      if (statusElem) {
        statusElem.className = 'badge badge-disponible';
        statusElem.textContent = 'ONLINE';
      }
      if (pingElem) { pingElem.textContent = `${latency} ms`; }
      return true;
    } else {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    if (pill) { pill.className = 'status-pill offline'; }
    if (statusElem) {
      statusElem.className = 'badge badge-ocupada';
      statusElem.textContent = 'OFFLINE';
    }
    if (pingElem) { pingElem.textContent = 'Timeout'; }
    return false;
  }
}

async function checkAllServicesHealth(notify = false) {
  if (!state.jwtToken || !isStaffRole()) return;
  const [h1, h2, h3, h4] = await Promise.all([
    checkServiceHealth('habitaciones', `${GATEWAY_URL}/api/gateway/health/habitaciones`, 'pill-habitaciones', 'status-text-hab', 'ping-hab'),
    checkServiceHealth('huespedes', `${GATEWAY_URL}/api/gateway/health/huespedes`, 'pill-huespedes', 'status-text-hue', 'ping-hue'),
    checkServiceHealth('alquileres', `${GATEWAY_URL}/api/gateway/health/alquileres`, 'pill-alquileres', 'status-text-alq', 'ping-alq'),
    checkServiceHealth('notificaciones', `${GATEWAY_URL}/api/gateway/health/notificaciones`, 'pill-notificaciones', null, null)
  ]);

  const monHab = document.getElementById('mon-status-hab');
  const monHue = document.getElementById('mon-status-hue');
  const monAlq = document.getElementById('mon-status-alq');
  if (monHab) { monHab.className = h1 ? 'badge badge-disponible' : 'badge badge-ocupada'; monHab.textContent = h1 ? 'ONLINE' : 'OFFLINE'; }
  if (monHue) { monHue.className = h2 ? 'badge badge-disponible' : 'badge badge-ocupada'; monHue.textContent = h2 ? 'ONLINE' : 'OFFLINE'; }
  if (monAlq) { monAlq.className = h3 ? 'badge badge-disponible' : 'badge badge-ocupada'; monAlq.textContent = h3 ? 'ONLINE' : 'OFFLINE'; }

  if (notify) {
    if (h1 && h2 && h3 && h4) {
      showToast('Todos los microservicios y el consumidor Kafka están ONLINE.', 'success');
    } else {
      showToast('Atención: Algunos microservicios no responden. Revisa los contenedores.', 'error');
    }
  }
}

// ==========================================
// Data Fetching & Sync
// ==========================================
async function refreshAll() {
  if (!state.jwtToken) return;
  const tasks = [
    loadHabitaciones(),
    loadAlquileres(),
    loadAutomatizacionesYEventos()
  ];
  if (isStaffRole()) {
    tasks.push(loadHuespedes(), checkAllServicesHealth());
  }
  await Promise.allSettled(tasks);
  if (isStaffRole()) {
    updateDashboardKPIs();
  }
}

// 1. Habitaciones (:8001)
async function loadHabitaciones() {
  try {
    const res = await apiFetch(`${API.habitaciones}/api/habitaciones`);
    if (!res.ok) throw new Error('Error al consultar habitaciones');
    state.habitaciones = await res.json();
    renderHabitaciones();
  } catch (err) {
    console.error(err);
  }
}

// 2. Huéspedes (:8082)
async function loadHuespedes() {
  try {
    const url = `${API.huespedes}/api/huespedes?soloActivos=${state.soloHuespedesActivos}`;
    const res = await apiFetch(url);
    if (!res.ok) throw new Error('Error al consultar huéspedes');
    const responseJson = await res.json();
    
    // Desempaquetar ApiResponse<T> de Spring Boot
    state.huespedes = responseJson.data || responseJson;
    renderHuespedes();
  } catch (err) {
    console.error(err);
  }
}

// 3. Alquileres (:3003)
async function loadAlquileres() {
  try {
    const res = await apiFetch(`${API.alquileres}/api/alquileres`);
    if (!res.ok) throw new Error('Error al consultar alquileres');
    state.alquileres = await res.json();
    if (state.busquedaAlquilerHuesped.trim() !== '') {
      await buscarAlquileresPorHuesped(state.busquedaAlquilerHuesped);
    } else {
      state.alquileresFiltrados = null;
      renderAlquileres();
    }
    renderDashboardRecentAlquileres();
  } catch (err) {
    console.error(err);
  }
}

async function buscarAlquileresPorHuesped(termino) {
  const query = termino.trim();
  if (!query) {
    state.alquileresFiltrados = null;
    renderAlquileres();
    return;
  }
  try {
    const url = `${API.alquileres}/api/alquileres?huesped=${encodeURIComponent(query)}`;
    const res = await apiFetch(url);
    if (!res.ok) throw new Error('Error al filtrar alquileres por huésped');
    state.alquileresFiltrados = await res.json();
    renderAlquileres();
  } catch (err) {
    console.error(err);
  }
}

// ==========================================
// Dashboard View
// ==========================================
function updateDashboardKPIs() {
  const vigentes = state.alquileres.filter(a => a.estado === 'vigente').length;
  const disponibles = state.habitaciones.filter(h => h.estado === 'Disponible').length;
  const ocupadas = state.habitaciones.filter(h => h.estado === 'Ocupada').length;
  const totalHab = state.habitaciones.length;
  const totalHuespedes = state.huespedes.length;
  const huespedesActivos = state.huespedes.filter(h => h.estadoLogico === true).length;

  document.getElementById('kpi-alquileres-vigentes').textContent = vigentes;
  document.getElementById('kpi-hab-disponibles').textContent = disponibles;
  document.getElementById('kpi-hab-ocupadas').textContent = ocupadas;
  document.getElementById('kpi-huespedes-activos').textContent = huespedesActivos;

  const descHabTotal = document.getElementById('kpi-hab-total-desc');
  if (descHabTotal) descHabTotal.textContent = `De un total de ${totalHab} registradas`;

  const descOcupadas = document.getElementById('kpi-hab-ocupadas-desc');
  if (descOcupadas) descOcupadas.textContent = `${ocupadas} de ${totalHab} en uso actual`;

  const descHuespedes = document.getElementById('kpi-huespedes-desc');
  if (descHuespedes) descHuespedes.textContent = `De un total de ${totalHuespedes} registrados`;

  const descAlq = document.getElementById('kpi-alq-desc');
  if (descAlq) descAlq.textContent = `${vigentes} en curso actualmente`;
}

function renderDashboardRecentAlquileres() {
  const tbody = document.querySelector('#tabla-dashboard-alquileres tbody');
  const recent = state.alquileres.slice(-5).reverse();

  if (recent.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No hay alquileres registrados aún.</td></tr>`;
    return;
  }

  tbody.innerHTML = recent.map(alq => {
    const habDesc = alq.habitacion_detalle ? `Hab. ${alq.habitacion_detalle.numero}` : `Hab. ID ${alq.habitacion_id}`;
    const hueDesc = alq.huesped_detalle
      ? `<span class="badge badge-finalizado" style="margin-right:6px;">ID #${alq.huesped_id}</span> ${alq.huesped_detalle.nombres} ${alq.huesped_detalle.apellidos}`
      : `Huésped ID #${alq.huesped_id}`;
    const badgeClass = alq.estado === 'vigente' ? 'badge-vigente' : alq.estado === 'finalizado' ? 'badge-finalizado' : 'badge-cancelado';

    return `
      <tr>
        <td><strong>#${alq.id}</strong></td>
        <td>${hueDesc}</td>
        <td>${habDesc}</td>
        <td>${alq.fecha_inicio} &rarr; ${alq.fecha_fin || 'Vigente'}</td>
        <td><strong>S/. ${Number(alq.monto).toFixed(2)}</strong></td>
        <td><span class="badge ${badgeClass}">${alq.estado.toUpperCase()}</span></td>
        <td>
          ${alq.estado === 'vigente' ? `
            <div style="display:flex; gap:6px;">
              <button class="btn-action btn-edit" onclick="openModalEditarAlquiler(${alq.id})" title="Modificar fechas de extensión o monto acordado (RF08)">
                ✏️ Editar
              </button>
              <button class="btn-action btn-finish" onclick="finalizarAlquiler(${alq.id})" title="Libera la habitación a Disponible">
                Finalizar
              </button>
            </div>
          ` : '<span class="text-muted">-</span>'}
        </td>
      </tr>
    `;
  }).join('');
}

// ==========================================
// Habitaciones Rendering & Actions
// ==========================================
function renderHabitaciones() {
  const container = document.getElementById('grid-habitaciones');
  let list = state.habitaciones;

  if (state.filtroHabitaciones !== 'todas') {
    list = list.filter(h => h.estado.toLowerCase() === state.filtroHabitaciones.toLowerCase());
  }

  if (list.length === 0) {
    container.innerHTML = `<div class="glass-panel" style="grid-column: 1/-1; text-align: center; color: var(--text-muted);">
      No se encontraron habitaciones con el filtro actual.
    </div>`;
    return;
  }

  container.innerHTML = list.map(hab => {
    const badgeClass = hab.estado === 'Disponible' ? 'badge-disponible' : hab.estado === 'Ocupada' ? 'badge-ocupada' : 'badge-mantenimiento';
    const isOccupied = hab.estado === 'Ocupada';

    return `
      <div class="room-card">
        <div class="room-header">
          <div>
            <span class="room-number">Hab. ${hab.numero}</span>
            <span class="room-piso">Piso ${hab.piso}</span>
          </div>
          <span class="badge ${badgeClass}">${hab.estado}</span>
        </div>

        <p class="room-desc">${hab.descripcion || 'Sin descripción adicional.'}</p>

        <div class="room-footer">
          <div class="room-price">
            S/. ${Number(hab.precio).toFixed(2)} <small>/ noche</small>
          </div>
          
          <div class="room-actions">
            ${isClienteRole() ? (
              hab.estado === 'Disponible'
                ? `<button class="btn btn-sm btn-primary" onclick="openModalNuevoAlquiler(${hab.id})">Reservar Ahora</button>`
                : `<span class="badge badge-ocupada" style="font-size:0.68rem;">No disponible</span>`
            ) : (!isOccupied ? `
              <button class="btn-action btn-edit" onclick="openModalEditarHabitacion(${hab.id})" title="Editar habitación">
                ✏️
              </button>
              <button class="btn-action" onclick="toggleMantenimientoHabitacion(${hab.id}, '${hab.estado}')" title="Alternar mantenimiento">
                ${hab.estado === 'Disponible' ? '🔧 Mant.' : '✓ Lib.'}
              </button>
              <button class="btn-action btn-cancel" onclick="eliminarHabitacion(${hab.id})" title="Eliminar habitación">
                🗑
              </button>
            ` : `
              <span class="badge badge-ocupada" style="font-size:0.68rem;" title="Controlado por Alquileres">En Alquiler</span>
            `)}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function toggleMantenimientoHabitacion(id, estadoActual) {
  const nuevoEstado = estadoActual === 'En Mantenimiento' ? 'Disponible' : 'En Mantenimiento';
  try {
    const res = await apiFetch(`${API.habitaciones}/api/habitaciones/${id}/estado`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estado: nuevoEstado })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Error al cambiar estado');
    }
    showToast(`Habitación ${id} actualizada a: ${nuevoEstado}`, 'success');
    await loadHabitaciones();
    updateDashboardKPIs();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function eliminarHabitacion(id) {
  if (!confirm(`¿Estás seguro de eliminar la habitación ID ${id}?`)) return;
  try {
    const res = await apiFetch(`${API.habitaciones}/api/habitaciones/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'No se pudo eliminar');
    }
    showToast('Habitación eliminada correctamente', 'success');
    await loadHabitaciones();
    updateDashboardKPIs();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// Modal Editar Habitación
function openModalEditarHabitacion(id) {
  const hab = state.habitaciones.find(h => h.id === id);
  if (!hab) {
    showToast('No se encontró la habitación en el estado local. Recarga la página.', 'error');
    return;
  }

  document.getElementById('edit-hab-id').value = hab.id;
  document.getElementById('edit-hab-numero').value = hab.numero;
  document.getElementById('edit-hab-piso').value = hab.piso;
  document.getElementById('edit-hab-descripcion').value = hab.descripcion || '';
  document.getElementById('edit-hab-precio').value = Number(hab.precio).toFixed(2);
  document.getElementById('edit-hab-estado').value = hab.estado;

  openModal('modal-editar-habitacion');
}

// ==========================================
// Huéspedes Rendering & Actions
// ==========================================
function renderHuespedes() {
  const tbody = document.querySelector('#tabla-huespedes tbody');
  let list = state.huespedes;

  if (state.busquedaHuesped.trim() !== '') {
    const query = state.busquedaHuesped.toLowerCase();
    list = list.filter(h => 
      h.dni?.toLowerCase().includes(query) ||
      h.nombres?.toLowerCase().includes(query) ||
      h.apellidos?.toLowerCase().includes(query) ||
      h.email?.toLowerCase().includes(query)
    );
  }

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No se encontraron huéspedes registrados.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(hue => {
    const isActivo = hue.estadoLogico === true;
    const badgeClass = isActivo ? 'badge-activo' : 'badge-inactivo';

    return `
      <tr>
        <td><strong>#${hue.id}</strong></td>
        <td>
          <strong>${hue.nombres} ${hue.apellidos}</strong>
          <br><small class="text-dim">${hue.nacionalidad || 'Peruana'}</small>
        </td>
        <td><code>${hue.dni}</code></td>
        <td>
          ${hue.tel ? `📞 ${hue.tel}<br>` : ''}
          <small class="text-muted">✉ ${hue.email || 'Sin correo'}</small>
        </td>
        <td>
          <small>${hue.fechaIngreso || 'N/A'} &rarr; ${hue.fechaSalida || 'N/A'}</small>
        </td>
        <td><span class="badge ${badgeClass}">${isActivo ? 'ACTIVO' : 'INACTIVO'}</span></td>
        <td>
          ${isActivo ? `
            <button class="btn-action btn-cancel" onclick="darDeBajaHuesped(${hue.id})" title="Aplica baja lógica si no tiene alquileres activos">
              Baja Lógica
            </button>
          ` : '<span class="text-muted">Dado de baja</span>'}
        </td>
      </tr>
    `;
  }).join('');
}

async function darDeBajaHuesped(id) {
  if (!confirm(`¿Dar de baja lógica al huésped ID ${id}?\n\n(Se verificará que no mantenga alquileres activos)`)) return;

  try {
    const res = await apiFetch(`${API.huespedes}/api/huespedes/${id}`, { method: 'DELETE' });
    const json = await res.json();

    if (res.status === 409) {
      showToast(json.message || 'El huésped mantiene un alquiler activo y no puede ser dado de baja.', 'error');
      return;
    }

    if (!res.ok) {
      throw new Error(json.message || 'Error al procesar la baja');
    }

    showToast('Huésped dado de baja lógica exitosamente', 'success');
    await loadHuespedes();
    updateDashboardKPIs();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// ==========================================
// Alquileres Rendering & Actions (Orquestador)
// ==========================================
function renderAlquileres() {
  const table = document.getElementById('tabla-alquileres');
  const thead = table.querySelector('thead');
  const tbody = table.querySelector('tbody');
  const cliente = isClienteRole();

  if (cliente) {
    thead.innerHTML = `
      <tr>
        <th>Habitación</th>
        <th>Periodo de Estadía</th>
        <th>Monto Total</th>
        <th>Estado</th>
        <th>Acciones</th>
      </tr>
    `;
  } else {
    thead.innerHTML = `
      <tr>
        <th>ID</th>
        <th>Huésped Asociado</th>
        <th>Habitación</th>
        <th>Periodo de Estadía</th>
        <th>Monto Total</th>
        <th>Estado</th>
        <th>Acciones</th>
      </tr>
    `;
  }

  let list = state.alquileresFiltrados !== null ? state.alquileresFiltrados : state.alquileres;

  if (state.filtroAlquileres !== 'todos') {
    list = list.filter(a => a.estado.toLowerCase() === state.filtroAlquileres.toLowerCase());
  }

  if (state.busquedaAlquilerHuesped.trim() !== '' && state.alquileresFiltrados === null) {
    const query = state.busquedaAlquilerHuesped.trim().toLowerCase();
    const queryId = query.replace(/^#/, '').replace(/^id:?/, '').trim();
    const isIdSearch = query.startsWith('#') || query.startsWith('id') || (/^\d+$/.test(query) && query.length <= 4);

    list = list.filter(a => {
      if (isIdSearch) {
        return String(a.huesped_id) === queryId;
      }
      const hue = a.huesped_detalle || {};
      const nombreCompleto = `${hue.nombres || ''} ${hue.apellidos || ''}`.toLowerCase();
      return (
        nombreCompleto.includes(query) ||
        (hue.dni || '').toLowerCase().includes(query) ||
        String(a.huesped_id) === query
      );
    });
  }

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${cliente ? 5 : 7}" class="text-center text-muted">${cliente ? 'Aún no tienes reservas con este filtro.' : 'No hay contratos de alquiler que coincidan con el filtro.'}</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(alq => {
    const habDesc = alq.habitacion_detalle ? 
      `Habitación ${alq.habitacion_detalle.numero} (Piso ${alq.habitacion_detalle.piso})` : 
      `Habitación ${alq.habitacion_id}`;

    const hueDesc = alq.huesped_detalle ? 
      `<span class="badge badge-finalizado" style="margin-right:6px;">ID #${alq.huesped_id}</span> <strong>${alq.huesped_detalle.nombres} ${alq.huesped_detalle.apellidos}</strong> <small class="text-muted">(DNI: ${alq.huesped_detalle.dni})</small>` : 
      `<span class="badge badge-finalizado" style="margin-right:6px;">ID #${alq.huesped_id}</span> <strong>Huésped #${alq.huesped_id}</strong>`;

    const badgeClass = alq.estado === 'vigente' ? 'badge-vigente' : alq.estado === 'finalizado' ? 'badge-finalizado' : 'badge-cancelado';
    const isVigente = alq.estado === 'vigente';

    const accionesHtml = isVigente ? `
      <div style="display:flex; gap:6px;">
        ${isStaffRole() ? `
          <button class="btn-action btn-edit" onclick="openModalEditarAlquiler(${alq.id})" title="Modificar fechas de extensión o monto acordado">
            ✏️ Editar
          </button>
          <button class="btn-action btn-finish" onclick="finalizarAlquiler(${alq.id})" title="Libera automáticamente la habitación a 'Disponible'">
            Finalizar
          </button>
        ` : ''}
        <button class="btn-action btn-cancel" onclick="cancelarAlquiler(${alq.id})" title="Cancela y libera la habitación">
          Cancelar
        </button>
      </div>
    ` : `<small class="text-muted">Finalizado</small>`;

    if (cliente) {
      return `
        <tr>
          <td><strong>${habDesc}</strong></td>
          <td>${alq.fecha_inicio} &rarr; ${alq.fecha_fin || 'Vigente'}</td>
          <td><strong>S/. ${Number(alq.monto).toFixed(2)}</strong></td>
          <td><span class="badge ${badgeClass}">${alq.estado.toUpperCase()}</span></td>
          <td>${accionesHtml}</td>
        </tr>
      `;
    }

    return `
      <tr>
        <td><strong>#${alq.id}</strong></td>
        <td>${hueDesc}</td>
        <td>${habDesc}</td>
        <td>${alq.fecha_inicio} &rarr; ${alq.fecha_fin || 'Vigente'}</td>
        <td><strong>S/. ${Number(alq.monto).toFixed(2)}</strong></td>
        <td><span class="badge ${badgeClass}">${alq.estado.toUpperCase()}</span></td>
        <td>${accionesHtml}</td>
      </tr>
    `;
  }).join('');
}

async function finalizarAlquiler(id) {
  if (!confirm(`¿Finalizar el alquiler #${id}?\n\nLa habitación será liberada automáticamente a 'Disponible'.`)) return;

  try {
    const res = await apiFetch(`${API.alquileres}/api/alquileres/${id}/finalizar`, {
      method: 'PATCH'
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Error al finalizar alquiler');
    }
    showToast(`Alquiler #${id} finalizado. La habitación ha sido liberada a 'Disponible'.`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

async function cancelarAlquiler(id) {
  const alq = state.alquileres.find(a => a.id === id);
  const habNum = alq && alq.habitacion_detalle ? alq.habitacion_detalle.numero : (alq ? alq.habitacion_id : id);
  const promptTxt = isClienteRole()
    ? `¿Deseas cancelar tu reserva en la Habitación ${habNum}?`
    : `¿Cancelar el alquiler #${id} (Habitación ${habNum})?`;
  if (!confirm(promptTxt)) return;

  try {
    const res = await apiFetch(`${API.alquileres}/api/alquileres/${id}/cancelar`, {
      method: 'PATCH'
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Error al cancelar');
    }
    showToast(
      isClienteRole()
        ? `Reserva en la Habitación ${habNum} cancelada.`
        : `Alquiler #${id} cancelado correctamente.`,
      'info'
    );
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// ==========================================
// Modals and Forms
// ==========================================
function openModal(id) {
  document.getElementById(id).classList.add('active');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('active');
}

// Modal Nuevo Alquiler
async function openModalNuevoAlquiler(preselectedHabitacionId = null) {
  const selectHue = document.getElementById('select-alquiler-huesped');
  const selectHab = document.getElementById('select-alquiler-habitacion');
  const inputIni = document.getElementById('alq-fecha-inicio');
  const inputFin = document.getElementById('alq-fecha-fin');

  selectHue.innerHTML = '<option value="">Cargando huéspedes activos...</option>';
  selectHab.innerHTML = '<option value="">Cargando habitaciones disponibles...</option>';
  
  // Set default dates (today to in 3 days)
  const today = new Date().toISOString().split('T')[0];
  const next3Days = new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0];
  inputIni.value = today;
  inputFin.value = next3Days;

  openModal('modal-nuevo-alquiler');

  if (isClienteRole() && state.jwtUser && state.jwtUser.huesped_id) {
    selectHue.innerHTML = `<option value="${state.jwtUser.huesped_id}" selected>${state.jwtUser.nombre || state.jwtUser.username} (Huésped #${state.jwtUser.huesped_id})</option>`;
    selectHue.disabled = true;
    await loadHabitaciones();
  } else {
    selectHue.disabled = false;
    await Promise.all([loadHuespedes(), loadHabitaciones()]);
    const huespedesActivos = state.huespedes.filter(h => h.estadoLogico === true);
    if (huespedesActivos.length === 0) {
      selectHue.innerHTML = '<option value="">No hay huéspedes activos disponibles. Registre uno primero.</option>';
    } else {
      selectHue.innerHTML = '<option value="">-- Seleccione un huésped --</option>' + 
        huespedesActivos.map(h => `<option value="${h.id}">${h.nombres} ${h.apellidos} (DNI: ${h.dni})</option>`).join('');
    }
  }

  // Filter only available rooms
  const habitacionesDisponibles = state.habitaciones.filter(h => h.estado === 'Disponible');
  if (habitacionesDisponibles.length === 0) {
    selectHab.innerHTML = '<option value="">No hay habitaciones disponibles en este momento.</option>';
  } else {
    selectHab.innerHTML = '<option value="">-- Seleccione una habitación disponible --</option>' + 
      habitacionesDisponibles.map(h => `<option value="${h.id}" data-precio="${h.precio}">Hab. ${h.numero} (Piso ${h.piso}) - S/. ${Number(h.precio).toFixed(2)}/noche</option>`).join('');
    if (preselectedHabitacionId) {
      selectHab.value = String(preselectedHabitacionId);
    }
  }

  recalculateEstimatedMonto();
}

function openModalNuevaHabitacion() {
  document.getElementById('form-nueva-habitacion').reset();
  openModal('modal-nueva-habitacion');
}

function openModalNuevoHuesped() {
  document.getElementById('form-nuevo-huesped').reset();
  openModal('modal-nuevo-huesped');
}

// Modal Editar Alquiler Activo (RF08)
function openModalEditarAlquiler(id) {
  const alq = state.alquileres.find(a => a.id === id) ||
              (state.alquileresFiltrados && state.alquileresFiltrados.find(a => a.id === id));
  if (!alq) {
    showToast('No se encontró el alquiler en el estado local. Recarga la página.', 'error');
    return;
  }

  const hueDesc = alq.huesped_detalle
    ? `${alq.huesped_detalle.nombres} ${alq.huesped_detalle.apellidos} (DNI: ${alq.huesped_detalle.dni})`
    : `Huésped #${alq.huesped_id}`;

  const habLocal = state.habitaciones.find(h => h.id === alq.habitacion_id);
  const precioHab = (alq.habitacion_detalle && alq.habitacion_detalle.precio) || (habLocal && habLocal.precio) || 0;
  const habDesc = alq.habitacion_detalle
    ? `Hab. ${alq.habitacion_detalle.numero} (Piso ${alq.habitacion_detalle.piso}) - S/. ${Number(precioHab).toFixed(2)}/noche`
    : `Habitación #${alq.habitacion_id}`;

  document.getElementById('edit-alq-id').value = alq.id;
  document.getElementById('edit-alq-precio-hab').value = precioHab;
  document.getElementById('edit-alq-huesped-info').value = hueDesc;
  document.getElementById('edit-alq-habitacion-info').value = habDesc;
  document.getElementById('edit-alq-fecha-inicio').value = alq.fecha_inicio || '';
  document.getElementById('edit-alq-fecha-fin').value = alq.fecha_fin || alq.fecha_inicio || '';
  document.getElementById('edit-alq-monto').value = Number(alq.monto).toFixed(2);

  const hint = document.getElementById('hint-edit-calculo-monto');
  hint.textContent = 'Puedes ajustar la fecha de extensión o pactar un monto personalizado.';
  hint.style.color = 'var(--text-dim)';

  openModal('modal-editar-alquiler');
}

// Date and Price calculation helper
function initFormCalculations() {
  const inputIni = document.getElementById('alq-fecha-inicio');
  const inputFin = document.getElementById('alq-fecha-fin');
  const selectHab = document.getElementById('select-alquiler-habitacion');

  inputIni.addEventListener('change', recalculateEstimatedMonto);
  inputFin.addEventListener('change', recalculateEstimatedMonto);
  selectHab.addEventListener('change', recalculateEstimatedMonto);

  const editIni = document.getElementById('edit-alq-fecha-inicio');
  const editFin = document.getElementById('edit-alq-fecha-fin');
  if (editIni && editFin) {
    editIni.addEventListener('change', recalculateEditAlquilerMonto);
    editFin.addEventListener('change', recalculateEditAlquilerMonto);
  }
}

function recalculateEditAlquilerMonto() {
  const precio = parseFloat(document.getElementById('edit-alq-precio-hab').value || 0);
  const inputIni = document.getElementById('edit-alq-fecha-inicio');
  const inputFin = document.getElementById('edit-alq-fecha-fin');
  const inputMonto = document.getElementById('edit-alq-monto');
  const hint = document.getElementById('hint-edit-calculo-monto');

  if (!inputIni.value || !inputFin.value) return;

  const d1 = new Date(inputIni.value);
  const d2 = new Date(inputFin.value);

  if (d2 < d1) {
    hint.textContent = 'RN05: La fecha de fin no puede ser anterior a la de inicio.';
    hint.style.color = 'var(--rose)';
    return;
  }

  if (precio > 0) {
    const diffTime = d2 - d1;
    const noches = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
    const total = noches * precio;
    inputMonto.value = total.toFixed(2);
    hint.textContent = `Sugerido por extensión: ${noches} noche(s) × S/. ${precio.toFixed(2)} = S/. ${total.toFixed(2)} (puedes editar el monto manualmente).`;
    hint.style.color = 'var(--text-dim)';
  }
}

function recalculateEstimatedMonto() {
  const selectHab = document.getElementById('select-alquiler-habitacion');
  const inputIni = document.getElementById('alq-fecha-inicio');
  const inputFin = document.getElementById('alq-fecha-fin');
  const inputMonto = document.getElementById('alq-monto');
  const hint = document.getElementById('hint-calculo-monto');

  const selectedOpt = selectHab.selectedOptions[0];
  const precio = selectedOpt ? parseFloat(selectedOpt.dataset.precio || 0) : 0;

  if (!inputIni.value || !inputFin.value || !precio) {
    return;
  }

  const d1 = new Date(inputIni.value);
  const d2 = new Date(inputFin.value);
  const diffTime = d2 - d1;
  const noches = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));

  if (d2 < d1) {
    hint.textContent = 'La fecha de fin no puede ser anterior a la de inicio.';
    hint.style.color = 'var(--rose)';
    return;
  }

  const total = noches * precio;
  inputMonto.value = total.toFixed(2);
  hint.textContent = `Calculado: ${noches} noche(s) × S/. ${precio.toFixed(2)} = S/. ${total.toFixed(2)}`;
  hint.style.color = 'var(--text-dim)';
}

// Form Submit Handlers
function initForms() {
  // 1. Submit Nuevo Alquiler (Orchestrator Call)
  document.getElementById('form-nuevo-alquiler').addEventListener('submit', async (e) => {
    e.preventDefault();
    const huespedId = parseInt(document.getElementById('select-alquiler-huesped').value);
    const habitacionId = parseInt(document.getElementById('select-alquiler-habitacion').value);
    const fechaInicio = document.getElementById('alq-fecha-inicio').value;
    const fechaFin = document.getElementById('alq-fecha-fin').value;
    const monto = parseFloat(document.getElementById('alq-monto').value);

    if (!huespedId || !habitacionId) {
      showToast('Por favor selecciona tanto el huésped como la habitación', 'error');
      return;
    }

    const submitBtn = document.getElementById('btn-submit-alquiler');
    submitBtn.disabled = true;
    submitBtn.textContent = isClienteRole() ? 'Confirmando reserva...' : 'Registrando alquiler...';

    try {
      const res = await apiFetch(`${API.alquileres}/api/alquileres`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          huesped_id: huespedId,
          habitacion_id: habitacionId,
          fecha_inicio: fechaInicio,
          fecha_fin: fechaFin,
          monto: monto
        })
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.detail || 'Fallo en la creación de la reserva');
      }

      const habNum = data.habitacion_detalle && data.habitacion_detalle.numero ? data.habitacion_detalle.numero : data.habitacion_id;
      showToast(
        isClienteRole()
          ? `¡Reserva confirmada en la Habitación ${habNum} (${data.fecha_inicio} al ${data.fecha_fin || data.fecha_inicio})!`
          : `Alquiler #${data.id} registrado. La Habitación ${habNum} pasó a 'Ocupada'.`,
        'success'
      );
      closeModal('modal-nuevo-alquiler');
      await refreshAll();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Confirmar';
    }
  });

  // 1b. Submit Editar Alquiler Activo (RF08)
  const formEditarAlquiler = document.getElementById('form-editar-alquiler');
  if (formEditarAlquiler) {
    formEditarAlquiler.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = parseInt(document.getElementById('edit-alq-id').value);
      const fechaInicio = document.getElementById('edit-alq-fecha-inicio').value;
      const fechaFin = document.getElementById('edit-alq-fecha-fin').value;
      const monto = parseFloat(document.getElementById('edit-alq-monto').value);

      const submitBtn = document.getElementById('btn-submit-editar-alquiler');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Guardando...';

      try {
        const res = await apiFetch(`${API.alquileres}/api/alquileres/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fecha_inicio: fechaInicio,
            fecha_fin: fechaFin,
            monto: monto
          })
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.detail || 'Error al actualizar el contrato de alquiler');
        }

        showToast(`Contrato de alquiler #${id} actualizado exitosamente.`, 'success');
        closeModal('modal-editar-alquiler');
        await refreshAll();
      } catch (err) {
        showToast(`Error: ${err.message}`, 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Guardar Cambios';
      }
    });
  }

  // 2. Submit Editar Habitación
  document.getElementById('form-editar-habitacion').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = parseInt(document.getElementById('edit-hab-id').value);
    const numero = document.getElementById('edit-hab-numero').value.trim();
    const piso = parseInt(document.getElementById('edit-hab-piso').value);
    const descripcion = document.getElementById('edit-hab-descripcion').value.trim();
    const precio = parseFloat(document.getElementById('edit-hab-precio').value);
    const estado = document.getElementById('edit-hab-estado').value;

    const submitBtn = document.getElementById('btn-submit-editar-habitacion');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Guardando...';

    try {
      const res = await apiFetch(`${API.habitaciones}/api/habitaciones/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ numero, piso, descripcion, precio, estado })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Error al editar habitación');

      showToast(`Habitación ${data.numero} actualizada correctamente`, 'success');
      closeModal('modal-editar-habitacion');
      await loadHabitaciones();
      updateDashboardKPIs();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Guardar Cambios';
    }
  });

  // 3. Submit Nueva Habitación
  document.getElementById('form-nueva-habitacion').addEventListener('submit', async (e) => {
    e.preventDefault();
    const numero = document.getElementById('hab-numero').value.trim();
    const piso = parseInt(document.getElementById('hab-piso').value);
    const descripcion = document.getElementById('hab-descripcion').value.trim();
    const precio = parseFloat(document.getElementById('hab-precio').value);
    const estado = document.getElementById('hab-estado').value;

    try {
      const res = await apiFetch(`${API.habitaciones}/api/habitaciones`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          numero,
          piso,
          descripcion,
          precio,
          estado,
          fecha_creacion: new Date().toISOString().split('T')[0]
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Error al guardar habitación');

      showToast(`Habitación ${data.numero} registrada exitosamente`, 'success');
      closeModal('modal-nueva-habitacion');
      await loadHabitaciones();
      updateDashboardKPIs();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    }
  });

  // 4. Submit Nuevo Huésped
  document.getElementById('form-nuevo-huesped').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nombres = document.getElementById('hue-nombres').value.trim();
    const apellidos = document.getElementById('hue-apellidos').value.trim();
    const dni = document.getElementById('hue-dni').value.trim();
    const tel = document.getElementById('hue-tel').value.trim() || null;
    const email = document.getElementById('hue-email').value.trim();
    const direccion = document.getElementById('hue-direccion').value.trim() || null;
    const nacionalidad = document.getElementById('hue-nacionalidad').value.trim() || 'Peruana';
    const fechaNacimiento = document.getElementById('hue-nacimiento').value || null;

    try {
      const res = await apiFetch(`${API.huespedes}/api/huespedes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombres,
          apellidos,
          dni,
          tel,
          email,
          direccion,
          nacionalidad,
          fechaNacimiento
        })
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Error al registrar huésped');
      }

      showToast(`Huésped ${nombres} registrado correctamente con DNI ${dni}`, 'success');
      closeModal('modal-nuevo-huesped');
      await loadHuespedes();
      updateDashboardKPIs();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    }
  });

  // 5. Login desde pantalla /login
  const formGateLogin = document.getElementById('form-gate-login');
  if (formGateLogin) {
    formGateLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('gate-username').value.trim();
      const password = document.getElementById('gate-password').value;
      await performLogin(username, password);
    });
  }
}

async function quickLogin(username, password) {
  document.getElementById('gate-username').value = username;
  document.getElementById('gate-password').value = password;
  await performLogin(username, password);
}

async function performLogin(username, password) {
  const btn = document.getElementById('btn-login-submit');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Ingresando...';
  }
  try {
    const res = await fetch(`${GATEWAY_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Usuario o contraseña incorrectos');

    state.jwtToken = data.access_token;
    state.jwtUser = {
      username: data.username,
      role: data.role,
      huesped_id: data.huesped_id,
      nombre: data.nombre,
      jti: data.jti
    };
    sessionStorage.setItem('aura_jwt_token', state.jwtToken);
    sessionStorage.setItem('aura_jwt_user', JSON.stringify(state.jwtUser));

    updateUserUI();
    const rutaDestino = data.role === 'cliente' ? '/habitaciones' : '/admin/dashboard';
    applyRoleUI(rutaDestino, false);
    await refreshAll();
    showToast(`Bienvenido, ${data.nombre || data.username}`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Ingresar';
    }
  }
}

async function loadAutomatizacionesYEventos() {
  if (!state.jwtToken) return;
  try {
    const resNotif = await apiFetch(`${API.notificaciones}/api/notificaciones`);
    if (resNotif.ok) {
      const eventos = await resNotif.json();
      renderNotificacionesKafka(eventos);
    }
  } catch (err) {
    console.error(err);
  }

  if (!isStaffRole()) return;

  try {
    const [resAuto, resBlack] = await Promise.all([
      apiFetch(`${API.alquileres}/api/alquileres/automatizaciones/estado`),
      apiFetch(`${GATEWAY_URL}/auth/blacklist`)
    ]);

    if (resAuto.ok) {
      const auto = await resAuto.json();
      document.getElementById('auto-scheduler-status').textContent = auto.scheduler_activo ? 'ACTIVO' : 'INACTIVO';
      document.getElementById('auto-intervalo').textContent = `Cada ${auto.intervalo_segundos}s`;
      document.getElementById('auto-ultima-ej').textContent = auto.ultima_ejecucion ? formatFechaLegible(auto.ultima_ejecucion) : 'Pendiente';
      document.getElementById('auto-ciclos').textContent = auto.ejecuciones_totales ?? 0;
      document.getElementById('auto-total-fin').textContent = auto.total_auto_finalizados ?? 0;
    }

    if (resBlack.ok) {
      const blk = await resBlack.json();
      document.getElementById('blacklist-count-badge').textContent = `${blk.blacklist_size} cerradas`;
      const listEl = document.getElementById('blacklist-jti-list');
      listEl.innerHTML = blk.revoked_jtis && blk.revoked_jtis.length
        ? `${blk.revoked_jtis.length} sesión(es) revocada(s) bloqueada(s) en memoria.`
        : 'Ninguna sesión revocada aún.';
    }
  } catch (err) {
    console.error(err);
  }
}

function formatFechaLegible(isoStr) {
  if (!isoStr) return '-';
  const d = new Date(isoStr.endsWith('Z') ? isoStr : `${isoStr}Z`);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' });
}

function resolverNumeroHabitacion(ev) {
  if (ev.habitacion_numero) return ev.habitacion_numero;
  const habLocal = state.habitaciones.find(h => h.id === ev.habitacion_id);
  if (habLocal && habLocal.numero) return habLocal.numero;
  const alqLocal = state.alquileres.find(a => a.id === ev.alquiler_id);
  if (alqLocal && alqLocal.habitacion_detalle && alqLocal.habitacion_detalle.numero) {
    return alqLocal.habitacion_detalle.numero;
  }
  return ev.habitacion_id ?? '-';
}

function resolverFechasNotificacion(ev) {
  if (ev.fecha_inicio) {
    return ev.fecha_fin ? `${ev.fecha_inicio} al ${ev.fecha_fin}` : `Desde ${ev.fecha_inicio}`;
  }
  const alqLocal = state.alquileres.find(a => a.id === ev.alquiler_id);
  if (alqLocal && alqLocal.fecha_inicio) {
    return alqLocal.fecha_fin ? `${alqLocal.fecha_inicio} al ${alqLocal.fecha_fin}` : `Desde ${alqLocal.fecha_inicio}`;
  }
  return 'Estadía registrada';
}

function obtenerEtiquetaAmigable(evento) {
  const map = {
    ALQUILER_CREADO: 'Reserva Confirmada',
    ALQUILER_ACTUALIZADO: 'Estadía Actualizada',
    ALQUILER_FINALIZADO: 'Estadía Finalizada',
    ALQUILER_AUTO_FINALIZADO: 'Salida Completada',
    ALQUILER_CANCELADO: 'Reserva Cancelada'
  };
  return map[evento] || 'Notificación';
}

function normalizarMensajeCliente(ev, habNum, fechasTxt) {
  const raw = ev.mensaje || '';
  const contieneTecnicismos = /scheduler|alquiler #|huésped #|habitación #/i.test(raw);
  if (!contieneTecnicismos && raw) return raw;

  const habTxt = `Habitación ${habNum}`;
  switch (ev.evento) {
    case 'ALQUILER_CREADO':
      return `Tu reserva en la ${habTxt} (${fechasTxt}) fue confirmada. ¡Te esperamos en Aura Hotel!`;
    case 'ALQUILER_ACTUALIZADO':
      return `Se actualizaron las fechas o condiciones de tu estadía en la ${habTxt} (${fechasTxt}).`;
    case 'ALQUILER_FINALIZADO':
      return `Tu estadía en la ${habTxt} (${fechasTxt}) ha finalizado y la habitación quedó liberada.`;
    case 'ALQUILER_AUTO_FINALIZADO':
      return `Tu estadía en la ${habTxt} (${fechasTxt}) finalizó automáticamente al cumplirse la fecha de salida. La habitación quedó disponible.`;
    case 'ALQUILER_CANCELADO':
      return `Tu reserva en la ${habTxt} (${fechasTxt}) fue cancelada y la habitación volvió a estar disponible.`;
    default:
      return `Actualización sobre tu reserva de la ${habTxt} (${fechasTxt}).`;
  }
}

function renderNotificacionesKafka(eventos) {
  const tbody = document.querySelector('#tabla-notificaciones-kafka tbody');
  const thead = document.getElementById('thead-notificaciones');
  if (!tbody) return;

  const cliente = isClienteRole();
  if (thead) {
    thead.innerHTML = cliente
      ? `<tr><th>Estado</th><th>Habitación y Fechas</th><th>Detalle</th><th>Fecha</th></tr>`
      : `<tr><th>Estado</th><th>Habitación / Huésped</th><th>Detalle Automático</th><th>Procesado</th></tr>`;
  }

  if (!eventos || eventos.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted">Aún no hay notificaciones registradas.</td></tr>`;
    return;
  }

  tbody.innerHTML = eventos.map(ev => {
    const badgeClass = ev.evento && ev.evento.includes('CREADO')
      ? 'badge-disponible'
      : ev.evento && ev.evento.includes('AUTO')
        ? 'badge-vigente'
        : ev.evento && ev.evento.includes('CANCELADO')
          ? 'badge-cancelado'
          : 'badge-finalizado';

    const habNum = resolverNumeroHabitacion(ev);
    const fechasTxt = resolverFechasNotificacion(ev);
    const etiqueta = ev.etiqueta || obtenerEtiquetaAmigable(ev.evento);
    const mensajeFinal = normalizarMensajeCliente(ev, habNum, fechasTxt);

    const colContexto = cliente
      ? `<strong>Habitación ${habNum}</strong><br><small class="text-muted">${fechasTxt}</small>`
      : `<strong>Habitación ${habNum}</strong>${ev.huesped_nombre ? ` · ${ev.huesped_nombre}` : ''}<br><small class="text-muted">${fechasTxt}</small>`;

    return `
      <tr>
        <td><span class="badge ${badgeClass}">${etiqueta}</span></td>
        <td>${colContexto}</td>
        <td>${mensajeFinal}</td>
        <td><small class="text-muted">${formatFechaLegible(ev.procesado_en)}</small></td>
      </tr>
    `;
  }).join('');
}

async function ejecutarVencidosAhora() {
  try {
    const res = await apiFetch(`${API.alquileres}/api/alquileres/automatizaciones/ejecutar-vencidos`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Error al ejecutar automatización');
    showToast(`Revisión automática completada: ${data.procesados} contrato(s) vencido(s) finalizado(s).`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

function updateUserUI() {
  const sideName = document.getElementById('sidebar-user-name');
  const sideRole = document.getElementById('sidebar-user-role');
  const sideAvatar = document.getElementById('sidebar-user-avatar');

  if (state.jwtUser && state.jwtToken) {
    const roleLabel = state.jwtUser.role === 'cliente'
      ? 'Cliente'
      : state.jwtUser.role === 'recepcionista'
        ? 'Recepción'
        : 'Administrador';
    if (sideName) sideName.textContent = state.jwtUser.nombre || state.jwtUser.username;
    if (sideRole) sideRole.textContent = roleLabel;
    if (sideAvatar) sideAvatar.textContent = (state.jwtUser.username || 'U').slice(0, 2).toUpperCase();
  } else {
    if (sideName) sideName.textContent = 'Invitado';
    if (sideRole) sideRole.textContent = 'Sin sesión activa';
    if (sideAvatar) sideAvatar.textContent = '?';
  }
}

async function cerrarSesion() {
  const token = state.jwtToken;
  try {
    if (token) {
      await fetch(`${GATEWAY_URL}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
    }
  } catch (_) {}

  limpiarSesionLocal();
  applyRoleUI('/login', false);
  showToast('Sesión cerrada correctamente.', 'info');
}

// Filter button events
function initFilters() {
  // Habitaciones filter
  document.querySelectorAll('[data-filter-hab]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-filter-hab]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.filtroHabitaciones = btn.dataset.filterHab;
      renderHabitaciones();
    });
  });

  // Alquileres filter
  document.querySelectorAll('[data-filter-alquiler]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-filter-alquiler]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.filtroAlquileres = btn.dataset.filterAlquiler;
      renderAlquileres();
    });
  });

  // Alquileres search by huésped
  const searchAlquilerInput = document.getElementById('input-buscar-alquiler-huesped');
  if (searchAlquilerInput) {
    searchAlquilerInput.addEventListener('input', (e) => {
      state.busquedaAlquilerHuesped = e.target.value;
      if (!state.busquedaAlquilerHuesped.trim()) {
        state.alquileresFiltrados = null;
        if (debounceAlquilerSearch) clearTimeout(debounceAlquilerSearch);
        renderAlquileres();
        return;
      }
      renderAlquileres();
      if (debounceAlquilerSearch) clearTimeout(debounceAlquilerSearch);
      debounceAlquilerSearch = setTimeout(() => {
        buscarAlquileresPorHuesped(state.busquedaAlquilerHuesped);
      }, 250);
    });
  }

  // Huéspedes search & active toggle
  const searchInput = document.getElementById('input-buscar-huesped');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.busquedaHuesped = e.target.value;
      renderHuespedes();
    });
  }

  const toggleActivosBtn = document.getElementById('btn-toggle-huespedes-activos');
  if (toggleActivosBtn) {
    toggleActivosBtn.addEventListener('click', () => {
      state.soloHuespedesActivos = !state.soloHuespedesActivos;
      toggleActivosBtn.classList.toggle('active', state.soloHuespedesActivos);
      toggleActivosBtn.textContent = state.soloHuespedesActivos ? 'Solo Activos' : 'Todos los Huéspedes';
      loadHuespedes();
    });
  }
}
