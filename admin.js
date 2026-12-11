import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getFirestore,
    collection,
    doc,
    getDocs,
    updateDoc,
    arrayUnion,
    increment
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAAQ4f1wD8W3WOoZANRO5KvOJW2gfP_wwE",
    authDomain: "bancomovil-421ff.firebaseapp.com",
    projectId: "bancomovil-421ff",
    storageBucket: "bancomovil-421ff.firebasestorage.app",
    messagingSenderId: "280973267975",
    appId: "1:280973267975:web:c99d0bc0cd665faee346a2",
    measurementId: "G-LJH4R34Y63"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const ADMIN_SESSION_KEY = "novawallet_admin_session";
const BOT_URL_STORAGE_KEY = "novawallet_wa_bot_url";
const DEFAULT_BOT_URL = "http://localhost:3001";

function normalizeBotUrl(rawUrl) {
    let cleaned = String(rawUrl || "").trim();
    if (!cleaned) return DEFAULT_BOT_URL;
    if (!/^https?:\/\//i.test(cleaned)) {
        const lower = cleaned.toLowerCase();
        const isHttps = lower.includes("ngrok") || lower.includes("onrender.com") || lower.includes("github.io");
        cleaned = `${isHttps ? "https" : "http"}://${cleaned}`;
    }
    try {
        const parsed = new URL(cleaned);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return DEFAULT_BOT_URL;
        return parsed.toString().replace(/\/+$/, "");
    } catch (_) {
        return DEFAULT_BOT_URL;
    }
}

let botBaseUrl = normalizeBotUrl(localStorage.getItem(BOT_URL_STORAGE_KEY) || DEFAULT_BOT_URL);
localStorage.setItem(BOT_URL_STORAGE_KEY, botBaseUrl);

let walletsCache = [];
let pendingRecargasCache = [];
let historyRecargasCache = [];
let recargasPollTimer = null;

function formatMoney(val) {
    return '$' + Number(val || 0).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3000);
}

function getFormattedDate() {
    return new Date().toLocaleDateString('es-ES', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
}

function getInvoiceDateShort() {
    return new Date().toLocaleDateString('es-EC', {
        day: '2-digit', month: '2-digit', year: 'numeric'
    });
}

function getInvoiceHeaderDate() {
    return new Date().toLocaleDateString('es-EC', {
        weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
    }).toUpperCase();
}

function generateTransactionCode() {
    return '001' + Math.floor(1000000000 + Math.random() * 9000000000).toString();
}

function generateNewCardOnly() {
    const rand4 = () => Math.floor(1000 + Math.random() * 9000);
    const rand3 = () => Math.floor(100 + Math.random() * 900);
    return {
        cardNumber: `5412 ${rand4()} ${rand4()} ${rand4()}`,
        cardCvv: `${rand3()}`
    };
}

window.openAdminModal = function(id) {
    document.getElementById(id).classList.add('open');
};

window.closeAdminModal = function(id) {
    document.getElementById(id).classList.remove('open');
};

// Navegación lateral
const titles = {
    resumen: 'Resumen General',
    recargas: 'RECARGA PENDIENTE',
    wallets: 'Wallets y Saldo',
    tarjetas: 'Tarjetas Virtuales',
    movimientos: 'Movimientos Globales'
};

document.querySelectorAll('.side-menu li[data-section]').forEach(item => {
    item.addEventListener('click', () => {
        const sec = item.dataset.section;
        document.querySelectorAll('.side-menu li[data-section]').forEach(li => li.classList.remove('active'));
        item.classList.add('active');
        document.querySelectorAll('.admin-section').forEach(s => s.classList.remove('active'));
        document.getElementById(`sec-${sec}`).classList.add('active');
        document.getElementById('sectionTitle').textContent = titles[sec] || 'Panel Admin';
        if (sec === 'recargas') {
            loadRecargasPendientes();
        }
    });
});

function showAdminPanel(username) {
    sessionStorage.setItem(ADMIN_SESSION_KEY, username);
    document.getElementById('adminUserLabel').textContent = `@${username}`;
    document.getElementById('adminAuthScreen').style.display = 'none';
    document.getElementById('adminApp').style.display = 'flex';
    const urlInput = document.getElementById('adminBotUrlInput');
    if (urlInput) urlInput.value = botBaseUrl;
    loadAllWallets();
    loadRecargasPendientes();
    if (!recargasPollTimer) {
        recargasPollTimer = setInterval(loadRecargasPendientes, 3000);
    }
}

function showAdminLogin() {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    if (recargasPollTimer) {
        clearInterval(recargasPollTimer);
        recargasPollTimer = null;
    }
    document.getElementById('adminApp').style.display = 'none';
    document.getElementById('adminAuthScreen').style.display = 'grid';
}

// Login validando usuario y contraseña directamente en Firestore (colección `admins`)
document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawUser = document.getElementById('adminUsername').value.trim();
    const rawPass = document.getElementById('adminPassword').value.trim();

    if (!rawUser || !rawPass) {
        return showToast('Completa usuario y contraseña');
    }

    try {
        const snap = await getDocs(collection(db, 'admins'));
        const matchedAdmin = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .find(adm => {
                const dbUser = String(adm.username || '').trim().toLowerCase();
                const dbPass = String(adm.password || '').trim();
                const isActive = adm.active !== false;
                return isActive && dbUser === rawUser.toLowerCase() && dbPass === rawPass;
            });

        if (!matchedAdmin) {
            return showToast('Usuario o contraseña de administrador incorrectos');
        }

        const displayUser = String(matchedAdmin.username || rawUser).toUpperCase();
        showAdminPanel(displayUser);
        showToast(`Bienvenido ${displayUser}`);
    } catch (err) {
        console.error('Error consultando admins en Firestore:', err);
        showToast('No se pudo validar en Firestore: revisa las reglas de seguridad');
    }
});

document.getElementById('adminLogoutBtn').addEventListener('click', () => {
    showAdminLogin();
});

document.getElementById('saveAdminBotUrlBtn')?.addEventListener('click', () => {
    const input = document.getElementById('adminBotUrlInput');
    botBaseUrl = normalizeBotUrl(input.value);
    input.value = botBaseUrl;
    localStorage.setItem(BOT_URL_STORAGE_KEY, botBaseUrl);
    showToast(`URL del bot actualizada: ${botBaseUrl}`);
    loadRecargasPendientes();
});

// Restaurar sesión de pestaña si ya inició sesión
const savedAdminSession = sessionStorage.getItem(ADMIN_SESSION_KEY);
if (savedAdminSession) {
    showAdminPanel(savedAdminSession);
} else {
    showAdminLogin();
}

document.getElementById('refreshDataBtn').addEventListener('click', async () => {
    await Promise.all([loadAllWallets(), loadRecargasPendientes()]);
    showToast('Datos actualizados');
});

async function loadRecargasPendientes() {
    botBaseUrl = normalizeBotUrl(botBaseUrl);
    try {
        const res = await fetch(`${botBaseUrl}/api/recargas-pendientes`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        pendingRecargasCache = Array.isArray(data.pendientes) ? data.pendientes : [];
        historyRecargasCache = Array.isArray(data.historial) ? data.historial : [];
        updatePendingBadges();
        renderRecargasTables();
    } catch (_) {
        updatePendingBadges();
    }
}

function updatePendingBadges() {
    const count = pendingRecargasCache.length;
    const navBadge = document.getElementById('pendingBadgeCount');
    const statPending = document.getElementById('statPendingRecargas');
    if (navBadge) navBadge.textContent = String(count);
    if (statPending) statPending.textContent = String(count);
}

function renderRecargasTables() {
    const pendingContainer = document.getElementById('pendingRecargasContainer');
    const historyContainer = document.getElementById('historyRecargasContainer');
    if (!pendingContainer || !historyContainer) return;

    if (pendingRecargasCache.length === 0) {
        pendingContainer.innerHTML = '<p class="muted">No hay recargas en estado RECARGA PENDIENTE.</p>';
    } else {
        pendingContainer.innerHTML = `
            <table>
                <thead>
                    <tr>
                        <th>Código</th>
                        <th>Cliente WhatsApp</th>
                        <th>ID / APODO</th>
                        <th>Producto</th>
                        <th>Método</th>
                        <th>Total</th>
                        <th>Estado</th>
                        <th>Acciones</th>
                    </tr>
                </thead>
                <tbody>
                    ${pendingRecargasCache.map(r => `
                        <tr>
                            <td><code>${r.txCode}</code></td>
                            <td>${r.phone || r.chatId}</td>
                            <td>
                                <div><strong>ID:</strong> ${r.ffUid || '-'}</div>
                                <div class="muted"><strong>APODO:</strong> ${r.ffApodo || '-'}</div>
                            </td>
                            <td><strong>${r.productoTexto || r.producto?.nombre || '-'}</strong></td>
                            <td>${r.metodo || '-'}</td>
                            <td><strong>${formatMoney(r.totalFinal)}</strong></td>
                            <td><span class="badge badge-off">RECARGA PENDIENTE</span></td>
                            <td>
                                <div class="action-row">
                                    <button type="button" class="btn-xs primary" onclick="aprobarRecargaAdmin('${r.txCode}')">
                                        Aceptar
                                    </button>
                                    <button type="button" class="btn-xs danger" onclick="rechazarRecargaAdmin('${r.txCode}')">
                                        Rechazar
                                    </button>
                                </div>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    const resolved = historyRecargasCache.filter(r => r.status !== 'RECARGA PENDIENTE');
    if (resolved.length === 0) {
        historyContainer.innerHTML = '<p class="muted">Sin recargas aprobadas o revertidas aún.</p>';
    } else {
        historyContainer.innerHTML = `
            <table>
                <thead>
                    <tr>
                        <th>Código</th>
                        <th>Cliente WhatsApp</th>
                        <th>ID / APODO</th>
                        <th>Producto</th>
                        <th>Total</th>
                        <th>Estado</th>
                    </tr>
                </thead>
                <tbody>
                    ${resolved.map(r => {
                        const badgeClass = r.status === 'RECARGA EXITOSO' ? 'badge-ok' : 'badge-off';
                        return `
                            <tr>
                                <td><code>${r.txCode}</code></td>
                                <td>${r.phone || r.chatId}</td>
                                <td>${r.ffUid || '-'} — ${r.ffApodo || '-'}</td>
                                <td>${r.productoTexto || r.producto?.nombre || '-'}</td>
                                <td><strong>${formatMoney(r.totalFinal)}</strong></td>
                                <td><span class="badge ${badgeClass}">${r.status}</span></td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }
}

window.aprobarRecargaAdmin = async function(txCode) {
    try {
        const res = await fetch(`${botBaseUrl}/api/recargas/${encodeURIComponent(txCode)}/aprobar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            return showToast(data.error || 'No se pudo aprobar la recarga');
        }
        showToast('Recarga aprobada: se envió RECARGA EXITOSO por WhatsApp');
        await loadRecargasPendientes();
    } catch (err) {
        showToast('Error conectando con el bot: ' + err.message);
    }
};

window.rechazarRecargaAdmin = async function(txCode) {
    try {
        const res = await fetch(`${botBaseUrl}/api/recargas/${encodeURIComponent(txCode)}/rechazar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            return showToast(data.error || 'No se pudo rechazar la recarga');
        }
        showToast('Recarga rechazada: dinero devuelto y factura REVERSO enviada');
        await Promise.all([loadRecargasPendientes(), loadAllWallets()]);
    } catch (err) {
        showToast('Error conectando con el bot: ' + err.message);
    }
};

async function loadAllWallets() {
    try {
        const snap = await getDocs(collection(db, 'wallets'));
        walletsCache = snap.docs.map(d => ({
            docId: d.id,
            ...d.data()
        }));
        renderStats();
        renderWalletsTable();
        renderCardsTable();
        renderMovements();
    } catch (err) {
        console.error('Error cargando wallets:', err);
        showToast('No se pudieron cargar las wallets: revisa reglas de Firestore');
    }
}

function renderStats() {
    const totalUsers = walletsCache.length;
    const totalBalance = walletsCache.reduce((acc, w) => acc + Number(w.balance || 0), 0);
    const frozenCards = walletsCache.filter(w => !w.cardPermanentBlocked && w.cardFrozen).length;
    const blockedCards = walletsCache.filter(w => Boolean(w.cardPermanentBlocked)).length;

    document.getElementById('statTotalUsers').textContent = totalUsers;
    document.getElementById('statTotalBalance').textContent = formatMoney(totalBalance);
    document.getElementById('statFrozenCards').textContent = frozenCards;
    document.getElementById('statBlockedCards').textContent = blockedCards;
    updatePendingBadges();
}

function renderWalletsTable() {
    const queryText = (document.getElementById('searchWalletInput').value || '').trim().toLowerCase();
    const filtered = walletsCache.filter(w => {
        const u = String(w.username || '').toLowerCase();
        const idAcc = String(w.accountNumber || '').toLowerCase();
        return !queryText || u.includes(queryText) || idAcc.includes(queryText);
    });

    const container = document.getElementById('walletsTableContainer');
    if (filtered.length === 0) {
        container.innerHTML = '<p class="muted">No se encontraron wallets.</p>';
        return;
    }

    container.innerHTML = `
        <table>
            <thead>
                <tr>
                    <th>Usuario</th>
                    <th>ID Wallet</th>
                    <th>Teléfono</th>
                    <th>Saldo</th>
                    <th>Acciones</th>
                </tr>
            </thead>
            <tbody>
                ${filtered.map(w => `
                    <tr>
                        <td><strong>@${w.username || 'usuario'}</strong></td>
                        <td><code>${w.accountNumber || '----'}</code></td>
                        <td>${w.phone || '-'}</td>
                        <td><strong>${formatMoney(w.balance)}</strong></td>
                        <td>
                            <div class="action-row">
                                <button type="button" class="btn-xs primary" onclick="openAdjustModal('${w.docId}')">
                                    Ajustar saldo
                                </button>
                            </div>
                        </td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}

document.getElementById('searchWalletInput').addEventListener('input', renderWalletsTable);

window.openAdjustModal = function(docId) {
    const wallet = walletsCache.find(w => w.docId === docId);
    if (!wallet) return;

    document.getElementById('adjustTargetUid').value = wallet.docId;
    document.getElementById('adjustTargetUsername').textContent = `@${wallet.username}`;
    document.getElementById('adjustCurrentBalance').textContent = formatMoney(wallet.balance);
    document.getElementById('adjustOperation').value = 'ADD';
    document.getElementById('adjustAmount').value = '';
    document.getElementById('adjustReason').value = '';
    window.openAdminModal('modal-ajuste-saldo');
};

document.getElementById('formAjusteSaldo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const targetUid = document.getElementById('adjustTargetUid').value;
    const op = document.getElementById('adjustOperation').value;
    const amount = parseFloat(document.getElementById('adjustAmount').value);
    const reason = document.getElementById('adjustReason').value.trim() || 'Ajuste administrativo';

    const wallet = walletsCache.find(w => w.docId === targetUid);
    if (!wallet || !amount || amount <= 0) {
        return showToast('Monto inválido');
    }

    const delta = op === 'ADD' ? amount : -amount;
    if (op === 'SUB' && amount > Number(wallet.balance || 0)) {
        return showToast('El usuario no tiene saldo suficiente para descontar ese monto');
    }

    try {
        const txCode = generateTransactionCode();
        const activeAdminName = sessionStorage.getItem(ADMIN_SESSION_KEY) || 'ADMIN';
        const txEntry = {
            id: Date.now(),
            type: op === 'ADD' ? 'in' : 'out',
            channel: 'wallet',
            channelLabel: 'Admin NovaWallet',
            title: op === 'ADD' ? 'Recarga a Wallet' : 'Descuento administrativo',
            recipientLabel: `@${wallet.username}`,
            recipientAccountId: wallet.accountNumber || '',
            senderUsername: activeAdminName.toLowerCase(),
            detail: reason,
            amount,
            date: getFormattedDate(),
            shortDate: getInvoiceDateShort(),
            headerDate: getInvoiceHeaderDate(),
            txCode
        };

        await updateDoc(doc(db, 'wallets', targetUid), {
            balance: increment(delta),
            transactions: arrayUnion(txEntry)
        });

        window.closeAdminModal('modal-ajuste-saldo');
        showToast('Saldo actualizado correctamente');
        await loadAllWallets();
    } catch (err) {
        console.error(err);
        showToast('Error al actualizar saldo: ' + err.message);
    }
});

function renderCardsTable() {
    const container = document.getElementById('cardsTableContainer');
    if (walletsCache.length === 0) {
        container.innerHTML = '<p class="muted">No hay tarjetas registradas.</p>';
        return;
    }

    container.innerHTML = `
        <table>
            <thead>
                <tr>
                    <th>Usuario</th>
                    <th>Tarjeta</th>
                    <th>CVV</th>
                    <th>Estado</th>
                    <th>Control</th>
                </tr>
            </thead>
            <tbody>
                ${walletsCache.map(w => {
                    const isPerm = Boolean(w.cardPermanentBlocked);
                    const isOff = Boolean(w.cardFrozen);
                    let badgeHtml = '<span class="badge badge-ok">ACTIVA (ON)</span>';
                    if (isPerm) {
                        badgeHtml = '<span class="badge badge-bad">BLOQUEADA PERMANENTE</span>';
                    } else if (isOff) {
                        badgeHtml = '<span class="badge badge-off">APAGADA (OFF)</span>';
                    }

                    return `
                        <tr>
                            <td><strong>@${w.username || 'usuario'}</strong></td>
                            <td><code>${w.cardNumber || '----'}</code></td>
                            <td><code>${w.cardCvv || '---'}</code></td>
                            <td>${badgeHtml}</td>
                            <td>
                                <div class="action-row">
                                    ${!isPerm ? `
                                        <button type="button" class="btn-xs primary" onclick="adminTogglePower('${w.docId}', ${!isOff})">
                                            ${isOff ? 'Encender (ON)' : 'Apagar (OFF)'}
                                        </button>
                                        <button type="button" class="btn-xs danger" onclick="adminPermanentBlock('${w.docId}')">
                                            Bloquear permanente
                                        </button>
                                    ` : `
                                        <button type="button" class="btn-xs primary" onclick="adminIssueNewCard('${w.docId}')">
                                            Emitir nueva tarjeta
                                        </button>
                                    `}
                                </div>
                            </td>
                        </tr>
                    `;
                }).join('')}
            </tbody>
        </table>
    `;
}

window.adminTogglePower = async function(docId, nextOff) {
    try {
        await updateDoc(doc(db, 'wallets', docId), { cardFrozen: nextOff });
        showToast(nextOff ? 'Tarjeta apagada (OFF)' : 'Tarjeta encendida (ON)');
        await loadAllWallets();
    } catch (err) {
        showToast('Error: ' + err.message);
    }
};

window.adminPermanentBlock = async function(docId) {
    try {
        await updateDoc(doc(db, 'wallets', docId), {
            cardPermanentBlocked: true,
            cardFrozen: true
        });
        showToast('Tarjeta bloqueada permanentemente');
        await loadAllWallets();
    } catch (err) {
        showToast('Error: ' + err.message);
    }
};

window.adminIssueNewCard = async function(docId) {
    const newCard = generateNewCardOnly();
    try {
        await updateDoc(doc(db, 'wallets', docId), {
            cardNumber: newCard.cardNumber,
            cardCvv: newCard.cardCvv,
            cardFrozen: false,
            cardPermanentBlocked: false
        });
        showToast('Nueva tarjeta emitida');
        await loadAllWallets();
    } catch (err) {
        showToast('Error: ' + err.message);
    }
};

function getFlattenedMovements() {
    const list = [];
    walletsCache.forEach(w => {
        const txs = Array.isArray(w.transactions) ? w.transactions : [];
        txs.forEach(tx => {
            list.push({
                ...tx,
                ownerUsername: w.username || 'usuario'
            });
        });
    });
    return list.sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
}

function renderMovements() {
    const all = getFlattenedMovements();
    const recentContainer = document.getElementById('globalRecentTxs');

    recentContainer.innerHTML = all.length === 0
        ? '<p class="muted">Sin movimientos registrados.</p>'
        : `
            <table>
                <thead>
                    <tr>
                        <th>Usuario</th>
                        <th>Movimiento</th>
                        <th>Detalle</th>
                        <th>Fecha</th>
                        <th>Monto</th>
                    </tr>
                </thead>
                <tbody>
                    ${all.slice(0, 8).map(tx => `
                        <tr>
                            <td><strong>@${tx.ownerUsername}</strong></td>
                            <td>${tx.title}</td>
                            <td class="muted">${tx.detail || ''}</td>
                            <td class="muted">${tx.date || ''}</td>
                            <td><strong>${tx.type === 'in' ? '+' : '-'}${formatMoney(tx.amount)}</strong></td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;

    const channelFilter = document.getElementById('filterTxChannel').value;
    const filtered = channelFilter === 'ALL'
        ? all
        : all.filter(tx => (tx.channel || 'wallet') === channelFilter);

    const fullContainer = document.getElementById('allMovementsContainer');
    fullContainer.innerHTML = filtered.length === 0
        ? '<p class="muted">No hay movimientos para este filtro.</p>'
        : `
            <table>
                <thead>
                    <tr>
                        <th>Usuario</th>
                        <th>Canal</th>
                        <th>Movimiento</th>
                        <th>Detalle</th>
                        <th>Fecha</th>
                        <th>Monto</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map(tx => `
                        <tr>
                            <td><strong>@${tx.ownerUsername}</strong></td>
                            <td><code>${tx.channel || 'wallet'}</code></td>
                            <td>${tx.title}</td>
                            <td class="muted">${tx.detail || ''}</td>
                            <td class="muted">${tx.date || ''}</td>
                            <td><strong>${tx.type === 'in' ? '+' : '-'}${formatMoney(tx.amount)}</strong></td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
}

document.getElementById('filterTxChannel').addEventListener('change', renderMovements);