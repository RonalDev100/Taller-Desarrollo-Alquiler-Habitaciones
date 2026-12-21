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

function apiFetch(url, options = {}) {
  const headers = {
    ...(options.headers || {}),
    'X-API-KEY': GATEWAY_API_KEY
  };
  if (state.jwtToken) {
    headers['Authorization'] = `Bearer ${state.jwtToken}`;
  }
  return fetch(url, { ...options, headers });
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
  updateJwtBadge();
  applyRoleUI();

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
      switchTab(tab);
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

function switchTab(tabId) {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  document.querySelectorAll('.content-view').forEach(view => {
    view.classList.toggle('active', view.id === `view-${tabId}`);
  });

  const titles = {
    login: { title: 'Acceso al Sistema', subtitle: 'Autenticación JWT y control de acceso por roles (RBAC)' },
    dashboard: { title: 'Dashboard General', subtitle: 'Monitoreo y orquestación integral de la plataforma hotelera' },
    alquileres: {
      title: isClienteRole() ? 'Mis Alquileres y Reservas' : 'Gestión de Alquileres',
      subtitle: isClienteRole() ? 'Consulta tus estadías activas o cancela reservas vigentes' : 'Orquestador central de contratos de alquiler'
    },
    habitaciones: {
      title: isClienteRole() ? 'Habitaciones Disponibles' : 'Catálogo de Habitaciones',
      subtitle: isClienteRole() ? 'Elige una habitación disponible y reserva al instante' : 'Administración de catálogo, tarifas y disponibilidad'
    },
    huespedes: { title: 'Directorio de Huéspedes', subtitle: 'Directorio de clientes y registro de pasajeros' },
    automatizaciones: {
      title: isClienteRole() ? 'Mis Notificaciones Automáticas' : 'Automatizaciones & Eventos Kafka',
      subtitle: isClienteRole() ? 'Mensajes generados automáticamente por tus reservas' : 'Scheduler automático, Blacklist JWT y consumidor Kafka en vivo'
    }
  };

  if (titles[tabId]) {
    document.getElementById('view-title').textContent = titles[tabId].title;
    document.getElementById('view-subtitle').textContent = titles[tabId].subtitle;
  }
}

function applyRoleUI() {
  const loggedIn = Boolean(state.jwtToken && state.jwtUser);
  const staff = isStaffRole();
  const cliente = isClienteRole();

  const navDashboard = document.querySelector('[data-tab="dashboard"]');
  const navAlquileres = document.querySelector('[data-tab="alquileres"]');
  const navHabitaciones = document.querySelector('[data-tab="habitaciones"]');
  const navHuespedes = document.getElementById('nav-huespedes');
  const navAuto = document.getElementById('nav-automatizaciones');
  const navAutoLabel = document.getElementById('nav-automatizaciones-label');
  const pills = document.getElementById('header-service-pills');
  const btnNuevaHab = document.getElementById('btn-nueva-habitacion');
  const btnNuevoAlq = document.querySelector('#view-alquileres .btn-primary');
  const searchAlqBox = document.querySelector('#view-alquileres .search-box');
  const habFilterGroup = document.getElementById('hab-filter-group');
  const adminAutoCards = document.getElementById('admin-automation-cards');
  const tituloNotif = document.getElementById('titulo-notificaciones-kafka');

  if (!loggedIn) {
    [navDashboard, navAlquileres, navHabitaciones, navHuespedes, navAuto].forEach(el => {
      if (el) el.style.display = 'none';
    });
    if (pills) pills.style.display = 'none';
    switchTab('login');
    return;
  }

  if (navDashboard) navDashboard.style.display = staff ? 'flex' : 'none';
  if (navHuespedes) navHuespedes.style.display = staff ? 'flex' : 'none';
  if (navAlquileres) navAlquileres.style.display = 'flex';
  if (navHabitaciones) navHabitaciones.style.display = 'flex';
  if (navAuto) navAuto.style.display = 'flex';
  if (pills) pills.style.display = staff ? 'flex' : 'none';
  if (btnNuevaHab) btnNuevaHab.style.display = staff ? 'inline-flex' : 'none';
  if (btnNuevoAlq) btnNuevoAlq.style.display = 'inline-flex';
  if (searchAlqBox) searchAlqBox.style.display = staff ? 'flex' : 'none';
  if (habFilterGroup) habFilterGroup.style.display = staff ? 'flex' : 'none';
  if (adminAutoCards) adminAutoCards.style.display = staff ? 'grid' : 'none';
  if (navAutoLabel) navAutoLabel.textContent = cliente ? 'Mis Notificaciones' : 'Automatizaciones & Kafka';
  if (tituloNotif) {
    tituloNotif.textContent = cliente
      ? 'Mis Notificaciones Automáticas (Kafka Consumer)'
      : 'Eventos Kafka Procesados Automáticamente (notificaciones-service)';
  }

  if (cliente) {
    state.filtroHabitaciones = 'Disponible';
  } else {
    state.filtroHabitaciones = 'todas';
  }

  const activeView = document.querySelector('.content-view.active');
  const currentId = activeView ? activeView.id.replace('view-', '') : 'login';
  if (currentId === 'login' || (cliente && (currentId === 'dashboard' || currentId === 'huespedes'))) {
    switchTab(staff ? 'dashboard' : 'habitaciones');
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
  const tbody = document.querySelector('#tabla-alquileres tbody');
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
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No hay contratos de alquiler que coincidan con el filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(alq => {
    const habDesc = alq.habitacion_detalle ? 
      `Habitación ${alq.habitacion_detalle.numero} (Piso ${alq.habitacion_detalle.piso})` : 
      `Habitación #${alq.habitacion_id}`;

    const hueDesc = alq.huesped_detalle ? 
      `<span class="badge badge-finalizado" style="margin-right:6px;">ID #${alq.huesped_id}</span> <strong>${alq.huesped_detalle.nombres} ${alq.huesped_detalle.apellidos}</strong> <small class="text-muted">(DNI: ${alq.huesped_detalle.dni})</small>` : 
      `<span class="badge badge-finalizado" style="margin-right:6px;">ID #${alq.huesped_id}</span> <strong>Huésped #${alq.huesped_id}</strong>`;

    const badgeClass = alq.estado === 'vigente' ? 'badge-vigente' : alq.estado === 'finalizado' ? 'badge-finalizado' : 'badge-cancelado';
    const isVigente = alq.estado === 'vigente';

    return `
      <tr>
        <td><strong>#${alq.id}</strong></td>
        <td>${hueDesc}</td>
        <td>${habDesc}</td>
        <td>${alq.fecha_inicio} &rarr; ${alq.fecha_fin || 'Vigente'}</td>
        <td><strong>S/. ${Number(alq.monto).toFixed(2)}</strong></td>
        <td><span class="badge ${badgeClass}">${alq.estado.toUpperCase()}</span></td>
        <td>
          ${isVigente ? `
            <div style="display:flex; gap:6px;">
              ${isStaffRole() ? `
                <button class="btn-action btn-edit" onclick="openModalEditarAlquiler(${alq.id})" title="Modificar fechas de extensión o monto acordado (RF08)">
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
          ` : `
            <small class="text-muted">Proceso cerrado</small>
          `}
        </td>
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
  if (!confirm(`¿Cancelar el alquiler #${id}?`)) return;

  try {
    const res = await apiFetch(`${API.alquileres}/api/alquileres/${id}/cancelar`, {
      method: 'PATCH'
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Error al cancelar alquiler');
    }
    showToast(`Alquiler #${id} cancelado correctamente.`, 'info');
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
    submitBtn.textContent = 'Orquestando transacción...';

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
        throw new Error(data.detail || 'Fallo en la creación del alquiler');
      }

      showToast(`¡Alquiler #${data.id} creado con éxito! La habitación pasó automáticamente a 'Ocupada'.`, 'success');
      closeModal('modal-nuevo-alquiler');
      await refreshAll();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Confirmar Alquiler';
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

  // 5. Login desde Gate principal y desde Modal JWT Authorizer
  const formGateLogin = document.getElementById('form-gate-login');
  if (formGateLogin) {
    formGateLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('gate-username').value.trim();
      const password = document.getElementById('gate-password').value;
      await performLogin(username, password);
    });
  }

  const formJwtLogin = document.getElementById('form-jwt-login');
  if (formJwtLogin) {
    formJwtLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('jwt-username').value.trim();
      const password = document.getElementById('jwt-password').value;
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
  const output = document.getElementById('jwt-status-output');
  try {
    const res = await fetch(`${GATEWAY_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Error al emitir JWT');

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

    const preview = document.getElementById('jwt-token-preview');
    if (preview) preview.value = state.jwtToken;
    if (output) {
      output.textContent = `200 OK · Token emitido para '${data.username}' (rol: ${data.role}, jti: ${data.jti})`;
      output.style.color = 'var(--emerald)';
    }
    updateJwtBadge();
    applyRoleUI();
    await refreshAll();
    showToast(`Sesión iniciada como ${data.username} (${data.role})`, 'success');
  } catch (err) {
    if (output) {
      output.textContent = `Error: ${err.message}`;
      output.style.color = 'var(--rose)';
    }
    showToast(`Error JWT: ${err.message}`, 'error');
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
      document.getElementById('auto-ultima-ej').textContent = auto.ultima_ejecucion || 'Pendiente';
      document.getElementById('auto-ciclos').textContent = auto.ejecuciones_totales ?? 0;
      document.getElementById('auto-total-fin').textContent = auto.total_auto_finalizados ?? 0;
    }

    if (resBlack.ok) {
      const blk = await resBlack.json();
      document.getElementById('blacklist-count-badge').textContent = `${blk.blacklist_size} revocados`;
      const listEl = document.getElementById('blacklist-jti-list');
      listEl.innerHTML = blk.revoked_jtis && blk.revoked_jtis.length
        ? blk.revoked_jtis.map(j => `<div><code>${j}</code></div>`).join('')
        : 'Sin tokens revocados aún.';
    }
  } catch (err) {
    console.error(err);
  }
}

function renderNotificacionesKafka(eventos) {
  const tbody = document.querySelector('#tabla-notificaciones-kafka tbody');
  if (!tbody) return;
  if (!eventos || eventos.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted">Aún no hay eventos Kafka registrados.</td></tr>`;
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
    return `
      <tr>
        <td><span class="badge ${badgeClass}">${ev.evento}</span></td>
        <td>Alquiler #${ev.alquiler_id ?? '-'} · Huésped #${ev.huesped_id ?? '-'}</td>
        <td>${ev.mensaje}</td>
        <td><small class="text-muted">${ev.procesado_en || '-'}</small></td>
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
    showToast(`Revisión automática ejecutada: ${data.procesados} alquiler(es) vencido(s) finalizado(s).`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

function updateJwtBadge() {
  const badge = document.getElementById('jwt-auth-badge');
  const btnLogout = document.getElementById('btn-logout-direct');
  const sideName = document.getElementById('sidebar-user-name');
  const sideRole = document.getElementById('sidebar-user-role');
  const sideAvatar = document.getElementById('sidebar-user-avatar');

  if (state.jwtUser && state.jwtToken) {
    if (badge) badge.textContent = `JWT: ${state.jwtUser.username} (${state.jwtUser.role})`;
    if (btnLogout) btnLogout.style.display = 'inline-flex';
    if (sideName) sideName.textContent = state.jwtUser.nombre || state.jwtUser.username;
    if (sideRole) sideRole.textContent = `Rol: ${state.jwtUser.role.toUpperCase()}`;
    if (sideAvatar) sideAvatar.textContent = (state.jwtUser.username || 'U').slice(0, 2).toUpperCase();
  } else {
    if (badge) badge.textContent = 'JWT: Invitado';
    if (btnLogout) btnLogout.style.display = 'none';
    if (sideName) sideName.textContent = 'Invitado';
    if (sideRole) sideRole.textContent = 'Sin sesión activa';
    if (sideAvatar) sideAvatar.textContent = '?';
  }
}

function openModalJwtAuth() {
  const preview = document.getElementById('jwt-token-preview');
  const output = document.getElementById('jwt-status-output');
  if (preview) {
    preview.value = state.jwtToken || '';
  }
  if (output && state.jwtUser && state.jwtToken) {
    output.textContent = `Sesión activa: '${state.jwtUser.username}' (rol: ${state.jwtUser.role}, jti: ${state.jwtUser.jti})`;
    output.style.color = 'var(--emerald)';
  }
  openModal('modal-jwt-auth');
}

async function probarJwtPerfil() {
  const output = document.getElementById('jwt-status-output');
  const token = state.jwtToken || document.getElementById('jwt-token-preview').value.trim();
  try {
    const res = await fetch(`${GATEWAY_URL}/api/perfil`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const data = await res.json();
    if (!res.ok) {
      output.textContent = `HTTP ${res.status}: ${data.detail || 'No autorizado'}`;
      output.style.color = 'var(--rose)';
      showToast(`GET /api/perfil → ${res.status}: ${data.detail}`, 'error');
      return;
    }
    output.textContent = `HTTP 200 OK · Usuario: ${data.usuario.username}, Rol: ${data.usuario.role}`;
    output.style.color = 'var(--emerald)';
    showToast(`Perfil verificado (${data.usuario.username} - ${data.usuario.role})`, 'success');
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
    output.style.color = 'var(--rose)';
  }
}

async function probarJwtAdmin() {
  const output = document.getElementById('jwt-status-output');
  const token = state.jwtToken || document.getElementById('jwt-token-preview').value.trim();
  try {
    const res = await fetch(`${GATEWAY_URL}/api/admin/borrar-sistema`, {
      method: 'DELETE',
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const data = await res.json();
    if (!res.ok) {
      output.textContent = `HTTP ${res.status}: ${data.detail || 'Acceso denegado'}`;
      output.style.color = 'var(--rose)';
      showToast(`DELETE /api/admin/borrar-sistema → ${res.status}: ${data.detail}`, 'error');
      return;
    }
    output.textContent = `HTTP 200 OK · ${data.message} (${data.admin})`;
    output.style.color = 'var(--emerald)';
    showToast(data.message, 'success');
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
    output.style.color = 'var(--rose)';
  }
}

async function probarJwtCrearHab() {
  const output = document.getElementById('jwt-status-output');
  const token = state.jwtToken || document.getElementById('jwt-token-preview').value.trim();
  try {
    const res = await fetch(`${GATEWAY_URL}/api/habitaciones`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': GATEWAY_API_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ numero: '999', piso: 9, descripcion: 'Prueba RBAC', precio: 100, estado: 'Disponible', fecha_creacion: '2026-12-21' })
    });
    const data = await res.json();
    if (!res.ok) {
      output.textContent = `HTTP ${res.status}: ${data.detail || 'Acceso denegado'}`;
      output.style.color = 'var(--rose)';
      showToast(`POST /api/habitaciones → ${res.status}: ${data.detail}`, 'error');
      return;
    }
    output.textContent = `HTTP 201 OK · Habitación ${data.numero} creada (rol autorizado).`;
    output.style.color = 'var(--emerald)';
    showToast(`POST /api/habitaciones permitido para tu rol`, 'success');
    await loadHabitaciones();
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
    output.style.color = 'var(--rose)';
  }
}

async function cerrarSesionJwt() {
  const output = document.getElementById('jwt-status-output');
  const token = state.jwtToken || document.getElementById('jwt-token-preview').value.trim();
  try {
    const res = await fetch(`${GATEWAY_URL}/auth/logout`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const data = await res.json();
    if (!res.ok) {
      output.textContent = `HTTP ${res.status}: ${data.detail || 'Error al cerrar sesión'}`;
      output.style.color = 'var(--rose)';
      showToast(`Logout → ${res.status}: ${data.detail}`, 'error');
      return;
    }
    state.jwtToken = null;
    state.jwtUser = null;
    sessionStorage.removeItem('aura_jwt_token');
    sessionStorage.removeItem('aura_jwt_user');
    updateJwtBadge();
    applyRoleUI();
    output.textContent = `200 OK · Token revocado en Blacklist (jti: ${data.jti}). Si vuelves a probar Perfil, responderá 401.`;
    output.style.color = 'var(--amber)';
    showToast('Sesión cerrada y token agregado a la Blacklist', 'info');
  } catch (err) {
    output.textContent = `Error: ${err.message}`;
    output.style.color = 'var(--rose)';
  }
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
