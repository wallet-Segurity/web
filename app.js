import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getFirestore,
    doc,
    setDoc,
    getDoc,
    updateDoc,
    onSnapshot,
    collection,
    query,
    where,
    getDocs,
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

// URL pública HTTPS de ngrok apuntando a tu bot local en el puerto 3001
const BOT_OTP_URL = "https://confused-trowel-owl.ngrok-free.dev/send-otp";

const SUPPORT_WELCOME_TEXT = "HOLA BIENVENIIDOS A CHAT EN QUE TE PUEDO AYUDAR";
const SUPPORT_AGENT_REPLY = "EN BREVE SE LE CONECTARA CON UN AGENTE";
const SUPPORT_OTHER_REPLY = "OTRO: ESCRIBA SU PROBLEMA";
const INACTIVITY_LOGOUT_MS = 5 * 60 * 1000; // 5 minutos de inactividad real

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let currentUser = null;
let userData = null;
let unsubscribeUser = null;
let hideBalance = false;
let showCardDetails = false;
let pendingRegistration = null;
let isVerifyingOtp = false;
let generatedWithdrawCode = null;
let verifiedRecipient = null;
let lastInvoiceData = null;
let inactivityTimeoutId = null;
let lastActivityUpdate = 0;

function clearSessionTimer() {
    if (inactivityTimeoutId) {
        clearTimeout(inactivityTimeoutId);
        inactivityTimeoutId = null;
    }
}

function resetSessionTimer(force = false) {
    if (!currentUser) {
        clearSessionTimer();
        return;
    }
    const now = Date.now();
    // Evita reiniciar el temporizador cientos de veces por segundo en mousemove
    if (!force && now - lastActivityUpdate < 1000) return;
    lastActivityUpdate = now;

    clearSessionTimer();
    inactivityTimeoutId = setTimeout(async () => {
        if (!currentUser) return;
        // Si la pestaña está oculta, espera hasta que vuelva a estar visible o haya actividad
        if (document.hidden) {
            resetSessionTimer(true);
            return;
        }
        try {
            await signOut(auth);
        } catch (_) {}
        showToast('Sesión cerrada por 5 minutos de inactividad');
    }, INACTIVITY_LOGOUT_MS);
}

function bindActivityTarget(target) {
    if (!target || typeof target.addEventListener !== 'function') return;
    ['pointerdown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'wheel'].forEach((evtName) => {
        target.addEventListener(evtName, () => {
            if (currentUser) resetSessionTimer();
        }, { passive: true });
    });
}

bindActivityTarget(window);
bindActivityTarget(document);

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUser) {
        resetSessionTimer(true);
    }
});

// Si el usuario está jugando dentro del iframe de juego2.html, también cuenta como actividad
const juegoFrame = document.getElementById('juego2Frame');
if (juegoFrame) {
    const attachIframeListeners = () => {
        try {
            const win = juegoFrame.contentWindow;
            const docFrame = juegoFrame.contentDocument;
            if (win) bindActivityTarget(win);
            if (docFrame) bindActivityTarget(docFrame);
        } catch (_) {
            // Si el iframe es de otro origen, se ignora sin romper el script
        }
    };
    juegoFrame.addEventListener('load', attachIframeListeners);
    attachIframeListeners();
}

function detectDevice() {
    const ua = navigator.userAgent.toLowerCase();
    const badge = document.getElementById('deviceBadge');
    if (!badge) return;
    if (/android/.test(ua)) {
        badge.innerHTML = '<i class="ph ph-android-logo"></i> <span>Android</span>';
    } else if (/iphone|ipad|ipod/.test(ua)) {
        badge.innerHTML = '<i class="ph ph-device-mobile"></i> <span>iOS</span>';
    } else {
        badge.innerHTML = '<i class="ph ph-desktop"></i> <span>Escritorio</span>';
    }
}

function formatMoney(amount) {
    return '$' + Number(amount || 0).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function showToast(msg) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3200);
}

function normalizePhone(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.startsWith('09') && digits.length === 10) {
        digits = '593' + digits.slice(1);
    }
    return digits ? `+${digits}` : '';
}

function formatWalletId(rawId) {
    const digits = String(rawId || '').replace(/\D/g, '').slice(0, 12);
    const parts = digits.match(/.{1,4}/g) || [];
    return parts.join(' ');
}

function validatePassword(password) {
    const hasUpperThenLower = /[A-Z][a-z]/.test(password);
    const hasRequiredSymbol = /[@#~€]/.test(password);
    return hasUpperThenLower && hasRequiredSymbol;
}

function generateWalletAccount() {
    const rand4 = () => Math.floor(1000 + Math.random() * 9000);
    const rand3 = () => Math.floor(100 + Math.random() * 900);
    return {
        accountNumber: `${rand4()} ${rand4()} ${rand4()}`,
        cardNumber: `5412 ${rand4()} ${rand4()} ${rand4()}`,
        cardCvv: `${rand3()}`
    };
}

function generateNewCardOnly() {
    const rand4 = () => Math.floor(1000 + Math.random() * 9000);
    const rand3 = () => Math.floor(100 + Math.random() * 900);
    return {
        cardNumber: `5412 ${rand4()} ${rand4()} ${rand4()}`,
        cardCvv: `${rand3()}`
    };
}

function generateSixDigitCode() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

function generateTransactionCode() {
    return '001' + Math.floor(1000000000 + Math.random() * 9000000000).toString();
}

// Alternar vistas Login / Registro / OTP
const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const otpVerifyBox = document.getElementById('otpVerifyBox');
const authSubtitle = document.getElementById('authSubtitle');

document.getElementById('goRegisterBtn').addEventListener('click', () => {
    loginForm.style.display = 'none';
    otpVerifyBox.style.display = 'none';
    registerForm.style.display = 'block';
    authSubtitle.textContent = 'Crea tu cuenta en la Wallet';
});

document.getElementById('goLoginBtn').addEventListener('click', () => {
    registerForm.style.display = 'none';
    otpVerifyBox.style.display = 'none';
    loginForm.style.display = 'block';
    authSubtitle.textContent = 'Inicia sesión con tu usuario y contraseña';
});

document.getElementById('backToRegisterBtn').addEventListener('click', () => {
    clearOtpInputs();
    otpVerifyBox.style.display = 'none';
    registerForm.style.display = 'block';
});

// 1. INICIAR SESIÓN CON USUARIO + CONTRASEÑA
loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('loginUsername').value.trim().toLowerCase();
    const password = document.getElementById('loginPassword').value;

    try {
        const userDocSnap = await getDoc(doc(db, 'usernames', username));
        if (!userDocSnap.exists()) {
            return showToast('El usuario no existe');
        }

        const email = userDocSnap.data().email;
        await signInWithEmailAndPassword(auth, email, password);
        showToast(`Bienvenido @${username}`);
    } catch (error) {
        console.error('Error al iniciar sesión:', error);
        if (error.code === 'permission-denied') {
            showToast('Firestore bloqueó la lectura: publica las reglas de Firestore');
        } else {
            showToast('Usuario o contraseña incorrectos');
        }
    }
});

// 2. REGISTRO: ENVÍA EL CÓDIGO A TRAVÉS DE LA URL PÚBLICA DE NGROK
registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const email = document.getElementById('regEmail').value.trim().toLowerCase();
    const username = document.getElementById('regUsername').value.trim().toLowerCase();
    const password = document.getElementById('regPassword').value;
    const rawPhone = document.getElementById('regPhone').value.trim();

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        return showToast('El usuario debe tener 3-20 caracteres (letras, números o _)');
    }

    if (!validatePassword(password)) {
        return showToast('La contraseña debe tener una mayúscula seguida de una minúscula y al menos uno de: @ # ~ €');
    }

    const cleanPhone = normalizePhone(rawPhone);
    if (cleanPhone.replace(/\D/g, '').length < 9) {
        return showToast('Ingresa un número de teléfono válido con código de país (ej. +5939...)');
    }

    try {
        const existingUser = await getDoc(doc(db, 'usernames', username));
        if (existingUser.exists()) {
            return showToast('Ese nombre de usuario ya está en uso');
        }

        const code = generateSixDigitCode();

        pendingRegistration = {
            email,
            username,
            password,
            phone: cleanPhone,
            code,
            createdAt: Date.now()
        };

        const resp = await fetch(BOT_OTP_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'ngrok-skip-browser-warning': 'true'
            },
            body: JSON.stringify({
                phone: cleanPhone,
                code: code,
                username: username
            })
        });

        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
            return showToast(data.error || `Error (${resp.status}) al enviar código por WhatsApp`);
        }

        registerForm.style.display = 'none';
        otpVerifyBox.style.display = 'block';
        authSubtitle.textContent = 'Verificación por WhatsApp';
        document.getElementById('otpPhoneLabel').textContent = `Teléfono: ${cleanPhone}`;
        document.getElementById('otpDevHint').textContent = '';
        document.getElementById('otpStatus').textContent = 'Escribe los 6 dígitos, se verificará automáticamente...';

        clearOtpInputs();
        otpInputs[0].focus();
        showToast('Código de 6 dígitos enviado a tu WhatsApp');
    } catch (error) {
        console.error('Error en registro / túnel ngrok:', error);
        if (error.code === 'permission-denied') {
            showToast('Permisos insuficientes en Firestore al verificar usuario');
        } else {
            showToast('No se pudo conectar con el servidor de WhatsApp (ngrok / bot.js)');
        }
    }
});

// 3. CASILLAS DE 6 DÍGITOS: VERIFICACIÓN AUTOMÁTICA SIN BOTÓN
const otpInputs = Array.from(document.querySelectorAll('.otp-digit'));

function clearOtpInputs() {
    otpInputs.forEach(inp => { inp.value = ''; });
}

otpInputs.forEach((input, idx) => {
    input.addEventListener('input', async () => {
        input.value = input.value.replace(/\D/g, '').slice(0, 1);

        if (input.value && idx < otpInputs.length - 1) {
            otpInputs[idx + 1].focus();
        }

        const enteredCode = otpInputs.map(i => i.value).join('');
        if (enteredCode.length === 6 && !isVerifyingOtp) {
            await verifySixDigitCode(enteredCode);
        }
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !input.value && idx > 0) {
            otpInputs[idx - 1].focus();
        }
    });

    input.addEventListener('paste', async (e) => {
        e.preventDefault();
        const pasted = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
        if (!pasted) return;

        pasted.split('').forEach((char, i) => {
            if (otpInputs[i]) otpInputs[i].value = char;
        });

        const nextIdx = Math.min(pasted.length, otpInputs.length - 1);
        otpInputs[nextIdx].focus();

        if (pasted.length === 6 && !isVerifyingOtp) {
            await verifySixDigitCode(pasted);
        }
    });
});

async function verifySixDigitCode(enteredCode) {
    const statusEl = document.getElementById('otpStatus');

    if (!pendingRegistration) {
        statusEl.textContent = 'No hay registro pendiente.';
        return;
    }

    if (enteredCode !== pendingRegistration.code) {
        statusEl.textContent = 'Código incorrecto. Intenta de nuevo.';
        clearOtpInputs();
        otpInputs[0].focus();
        return;
    }

    isVerifyingOtp = true;
    statusEl.textContent = 'Código verificado. Creando tu Wallet...';

    try {
        const { email, username, password, phone } = pendingRegistration;
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        const walletAcc = generateWalletAccount();

        await setDoc(doc(db, 'usernames', username), {
            uid: cred.user.uid,
            email: email,
            phone: phone
        });

        await setDoc(doc(db, 'wallets', cred.user.uid), {
            uid: cred.user.uid,
            username: username,
            email: email,
            phone: phone,
            verifiedPhone: true,
            balance: 0.00,
            accountNumber: walletAcc.accountNumber,
            cardNumber: walletAcc.cardNumber,
            cardCvv: walletAcc.cardCvv,
            cardFrozen: false,
            cardPermanentBlocked: false,
            transactions: [],
            supportMessages: []
        });

        pendingRegistration = null;
        clearOtpInputs();
        showToast('¡Wallet verificada y creada!');
    } catch (error) {
        console.error('Error al crear cuenta en Firebase:', error);
        statusEl.textContent = 'Error al crear cuenta: ' + error.message;
    } finally {
        isVerifyingOtp = false;
    }
}

// 4. SESIÓN Y ESCUCHA EN TIEMPO REAL
document.getElementById('logoutBtn').addEventListener('click', () => {
    clearSessionTimer();
    signOut(auth);
});

document.getElementById('accountLogoutRedBtn').addEventListener('click', () => {
    clearSessionTimer();
    signOut(auth);
});

onAuthStateChanged(auth, (user) => {
    if (user) {
        currentUser = user;
        document.getElementById('authScreen').style.display = 'none';
        document.getElementById('appContainer').style.display = 'flex';
        resetSessionTimer(true);
        listenWalletData(user.uid);
    } else {
        currentUser = null;
        userData = null;
        clearSessionTimer();
        if (unsubscribeUser) {
            unsubscribeUser();
            unsubscribeUser = null;
        }
        document.getElementById('appContainer').style.display = 'none';
        document.getElementById('authScreen').style.display = 'flex';
    }
});

function listenWalletData(uid) {
    if (unsubscribeUser) {
        unsubscribeUser();
        unsubscribeUser = null;
    }

    unsubscribeUser = onSnapshot(
        doc(db, 'wallets', uid),
        (snap) => {
            if (snap.exists()) {
                userData = snap.data();
                renderWallet();
            }
        },
        (error) => {
            console.error('Error escuchando wallet en Firestore:', error);
            if (error.code === 'permission-denied') {
                showToast('Error de permisos en Firestore al leer tu Wallet');
            }
        }
    );
}

function isCardPurchase(tx) {
    if (!tx) return false;
    if (tx.channel === 'card') return true;
    const text = `${tx.title || ''} ${tx.detail || ''}`.toLowerCase();
    return text.includes('compra con tarjeta') || text.includes('tarjeta');
}

function buildInvoiceFromTx(tx) {
    const sender = userData?.username || 'usuario';
    const senderId = userData?.accountNumber || '---- ---- ----';
    const fallbackCode = String(tx.id || Date.now()).replace(/\D/g, '').padEnd(13, '0').slice(0, 13);
    const txCode = tx.txCode || fallbackCode;

    return {
        headerDate: (tx.headerDate || getInvoiceHeaderDate()).toUpperCase(),
        subtitle: tx.title || 'Movimiento NovaWallet',
        amount: tx.amount,
        recipientLabel: tx.recipientLabel || tx.title || 'Movimiento Wallet',
        walletIdLabel: tx.recipientAccountId || tx.withdrawCode || senderId,
        senderUsername: tx.senderUsername || sender,
        shortDate: tx.shortDate || tx.date || getInvoiceDateShort(),
        channelLabel: tx.channelLabel || 'NovaWallet',
        note: tx.detail || 'Movimiento registrado',
        txCode
    };
}

window.openTransactionInvoice = function(txId) {
    if (!userData || !Array.isArray(userData.transactions)) return;
    const tx = userData.transactions.find(item => String(item.id) === String(txId));
    if (!tx) return showToast('No se encontró el detalle de este movimiento');
    openInvoiceModal(buildInvoiceFromTx(tx));
};

function renderAccountSection() {
    if (!userData) return;
    const accEl = document.getElementById('profileAccountNumber');
    const phoneEl = document.getElementById('profilePhone');
    const moneyEl = document.getElementById('profileMoney');

    if (accEl) accEl.textContent = userData.accountNumber || '0000 0000 0000';
    if (phoneEl) phoneEl.textContent = userData.phone || 'No registrado';
    if (moneyEl) {
        moneyEl.textContent = hideBalance ? '$ ••••••' : formatMoney(userData.balance);
    }
}

function renderWallet() {
    if (!userData) return;

    document.getElementById('userDisplay').textContent = `@${userData.username}`;
    document.getElementById('accountNumberDisplay').textContent = userData.accountNumber;
    document.getElementById('cardHolderName').textContent = `@${String(userData.username || '').toUpperCase()}`;

    const balanceEl = document.getElementById('balanceDisplay');
    const eyeIcon = document.getElementById('eyeIcon');
    if (hideBalance) {
        balanceEl.textContent = '$ ••••••';
        eyeIcon.className = 'ph ph-eye-slash';
    } else {
        balanceEl.textContent = formatMoney(userData.balance);
        eyeIcon.className = 'ph ph-eye';
    }

    renderAccountSection();

    const isPermanent = Boolean(userData.cardPermanentBlocked);
    const isOff = Boolean(userData.cardFrozen);

    const virtualCard = document.getElementById('virtualCard');
    const cardNumberDisplay = document.getElementById('cardNumberDisplay');
    const cardCvvDisplay = document.getElementById('cardCvvDisplay');
    const toggleCardBtn = document.getElementById('toggleCardDetailsBtn');
    const togglePowerBtn = document.getElementById('togglePowerCardBtn');
    const openPermBlockBtn = document.getElementById('openPermanentBlockBtn');
    const permBanner = document.getElementById('permanentBlockedBanner');
    const activeControls = document.getElementById('activeCardControls');
    const requestNewCardBox = document.getElementById('requestNewCardBox');

    if (showCardDetails && !isPermanent) {
        cardNumberDisplay.textContent = userData.cardNumber;
        cardCvvDisplay.textContent = userData.cardCvv;
        toggleCardBtn.innerHTML = '<i class="ph ph-eye-slash"></i> Ocultar datos';
    } else {
        const last4 = String(userData.cardNumber || '').slice(-4);
        cardNumberDisplay.textContent = `•••• •••• •••• ${last4}`;
        cardCvvDisplay.textContent = '•••';
        toggleCardBtn.innerHTML = '<i class="ph ph-eye"></i> Mostrar datos';
    }

    virtualCard.classList.toggle('frozen', !isPermanent && isOff);
    virtualCard.classList.toggle('invalidated', isPermanent);

    if (isPermanent) {
        permBanner.style.display = 'block';
        activeControls.style.display = 'none';
        requestNewCardBox.style.display = 'flex';
    } else {
        permBanner.style.display = 'none';
        activeControls.style.display = 'flex';
        requestNewCardBox.style.display = 'none';

        const stateLabel = isOff ? 'OFF' : 'ON';
        togglePowerBtn.innerHTML = `<i class="ph ph-power"></i> <span>APAGAR TARJETA: <strong>${stateLabel}</strong></span>`;
        openPermBlockBtn.disabled = false;
    }

    const txs = [...(userData.transactions || [])].reverse();
    renderTransactions('recentTransactionsList', txs.slice(0, 5), 'Sin movimientos en tu Wallet.');
    renderTransactions('fullTransactionsList', txs, 'Sin movimientos en tu Wallet.');

    const cardOnlyTxs = txs.filter(isCardPurchase);
    renderTransactions(
        'cardTransactionsList',
        cardOnlyTxs,
        'No tienes movimientos de compras con tu tarjeta.'
    );

    renderSupportChat();
}

function renderTransactions(containerId, list, emptyMsg) {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!list || list.length === 0) {
        container.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
        return;
    }

    container.innerHTML = list.map(tx => `
        <div class="tx-item">
            <div class="tx-left">
                <div class="tx-icon ${tx.type}">
                    <i class="ph ${tx.type === 'in' ? 'ph-arrow-down-left' : 'ph-arrow-up-right'}"></i>
                </div>
                <div>
                    <div class="tx-title">${tx.title}</div>
                    <div class="tx-date">${tx.detail} • ${tx.date}</div>
                </div>
            </div>
            <div class="tx-right">
                <div class="tx-amount ${tx.type === 'in' ? 'positive' : 'negative'}">
                    ${tx.type === 'in' ? '+' : '-'}${formatMoney(tx.amount)}
                </div>
                <button type="button" class="btn-invoice-sm" onclick="openTransactionInvoice('${tx.id}')">
                    <i class="ph ph-receipt"></i> Ver factura
                </button>
            </div>
        </div>
    `).join('');
}

// CHAT DE SOPORTE
function getSupportReplyForText(rawText) {
    const upper = String(rawText || '').trim().toUpperCase();
    if (upper.includes('RETIRAR MI DINERO DE ZENITH') || upper.includes('ZENITH')) {
        return SUPPORT_AGENT_REPLY;
    }
    if (upper.startsWith('OTRO') || upper.includes('ESCRIBA SU PROBLEMA')) {
        return SUPPORT_OTHER_REPLY;
    }
    if (upper.includes('ANTECION AL CLIENTE') || upper.includes('ATENCION AL CLIENTE') || upper.includes('REPORTE')) {
        return `ANTECION AL CLIENTE: REPORTE, PROBLEMA, AYUDA DE MI DINERO — ${SUPPORT_AGENT_REPLY}`;
    }
    return SUPPORT_AGENT_REPLY;
}

function renderSupportChat() {
    const container = document.getElementById('supportMessagesList');
    if (!container) return;

    const saved = Array.isArray(userData?.supportMessages) ? userData.supportMessages : [];
    const welcomeBubble = `
        <div class="chat-bubble bot">
            <div>${SUPPORT_WELCOME_TEXT}</div>
            <span class="chat-meta">Soporte NovaWallet</span>
        </div>
    `;

    const historyBubbles = saved.map(m => `
        <div class="chat-bubble ${m.sender === 'user' ? 'user' : 'bot'}">
            <div>${m.text}</div>
            <span class="chat-meta">${m.sender === 'user' ? `@${userData?.username || 'usuario'}` : 'Soporte'} • ${m.date || ''}</span>
        </div>
    `).join('');

    container.innerHTML = welcomeBubble + historyBubbles;
    container.scrollTop = container.scrollHeight;
}

async function appendSupportExchange(userText) {
    if (!currentUser || !userData) return;
    const cleanText = String(userText || '').trim();
    if (!cleanText) return;

    const nowLabel = getFormattedDate();
    const userMsg = {
        id: Date.now(),
        sender: 'user',
        text: cleanText,
        date: nowLabel
    };
    const botMsg = {
        id: Date.now() + 1,
        sender: 'bot',
        text: getSupportReplyForText(cleanText),
        date: nowLabel
    };

    try {
        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            supportMessages: arrayUnion(userMsg, botMsg)
        });
    } catch (err) {
        console.error('Error guardando mensaje de soporte:', err);
        showToast('No se pudo enviar el mensaje de soporte');
    }
}

document.querySelectorAll('.support-option-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
        const optionText = btn.dataset.supportOpt || btn.textContent.trim();
        await appendSupportExchange(optionText);
        const input = document.getElementById('supportMessageInput');
        if (input && optionText.startsWith('OTRO')) {
            input.focus();
        }
    });
});

document.getElementById('supportChatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('supportMessageInput');
    const msgVal = (input.value || '').trim();
    if (!msgVal) return;
    input.value = '';
    await appendSupportExchange(msgVal);
});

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

document.getElementById('toggleBalanceBtn').addEventListener('click', () => {
    hideBalance = !hideBalance;
    renderWallet();
});

document.getElementById('toggleCardDetailsBtn').addEventListener('click', () => {
    if (!userData || userData.cardPermanentBlocked) return;
    showCardDetails = !showCardDetails;
    renderWallet();
});

// APAGAR TARJETA: ON / OFF
document.getElementById('togglePowerCardBtn').addEventListener('click', async () => {
    if (!currentUser || !userData || userData.cardPermanentBlocked) return;
    const nextOff = !userData.cardFrozen;
    try {
        await updateDoc(doc(db, 'wallets', currentUser.uid), { cardFrozen: nextOff });
        showToast(nextOff ? 'Tarjeta apagada (OFF)' : 'Tarjeta encendida (ON)');
    } catch (err) {
        showToast('Error al cambiar estado: ' + err.message);
    }
});

// BLOQUEAR TARJETA PERMANENTE (ABRE AVISO)
document.getElementById('openPermanentBlockBtn').addEventListener('click', () => {
    if (!currentUser || !userData || userData.cardPermanentBlocked) return;
    window.openModal('modal-bloqueo-permanente');
});

document.getElementById('btnConfirmPermanentBlock').addEventListener('click', async () => {
    if (!currentUser || !userData) return;
    try {
        showCardDetails = false;
        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            cardPermanentBlocked: true,
            cardFrozen: true
        });
        window.closeModal('modal-bloqueo-permanente');
        showToast('Tarjeta bloqueada permanentemente');
    } catch (err) {
        showToast('Error al bloquear tarjeta: ' + err.message);
    }
});

// SOLICITAR OTRA TARJETA TRAS BLOQUEO PERMANENTE
document.getElementById('btnRequestNewCard').addEventListener('click', async () => {
    if (!currentUser || !userData) return;
    const newCard = generateNewCardOnly();
    try {
        showCardDetails = false;
        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            cardNumber: newCard.cardNumber,
            cardCvv: newCard.cardCvv,
            cardFrozen: false,
            cardPermanentBlocked: false
        });
        showToast('Nueva tarjeta emitida y activa');
    } catch (err) {
        showToast('Error al solicitar nueva tarjeta: ' + err.message);
    }
});

window.switchTab = function(tabName) {
    document.querySelectorAll('.nav-links li').forEach(li => {
        if (li.dataset.tab) li.classList.toggle('active', li.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-section').forEach(sec => {
        sec.classList.toggle('active', sec.id === `tab-${tabName}`);
    });
    if (tabName === 'soporte') {
        renderSupportChat();
    }
    if (tabName === 'cuenta') {
        renderAccountSection();
    }
};

document.querySelectorAll('.nav-links li[data-tab]').forEach(item => {
    item.addEventListener('click', () => window.switchTab(item.dataset.tab));
});

function resetRecipientLookup() {
    verifiedRecipient = null;
    const box = document.getElementById('recipientLookupBox');
    if (!box) return;
    box.className = 'recipient-check empty';
    box.textContent = 'Ingresa el ID de Wallet para verificar el nombre de usuario.';
}

function syncTransferFieldsRequired() {
    const mode = document.getElementById('transferMode').value;
    const isNova = mode === 'NOVA_WALLET';

    document.getElementById('transferNovaFields').style.display = isNova ? 'block' : 'none';
    document.getElementById('transferBankFields').style.display = isNova ? 'none' : 'block';

    document.getElementById('transferWalletId').required = isNova;
    document.getElementById('transferNovaAmount').required = isNova;

    document.getElementById('transferBank').required = !isNova;
    document.getElementById('transferAccountNumber').required = !isNova;
    document.getElementById('transferCedula').required = !isNova;
    document.getElementById('transferAccountType').required = !isNova;
    document.getElementById('transferBankAmount').required = !isNova;

    document.getElementById('btnSubmitTransfer').textContent = isNova
        ? 'Enviar y Generar Factura'
        : 'Enviar Saldo';
}

function resetWithdrawModal() {
    generatedWithdrawCode = null;
    document.getElementById('withdrawMethod').value = '';
    document.getElementById('withdrawPersonFields').style.display = 'none';
    document.getElementById('withdrawBankFields').style.display = 'none';
    document.getElementById('withdrawalCodeBox').style.display = 'none';
    document.getElementById('withdrawCodeDisplay').textContent = '_ _ _ _ _ _';
    document.getElementById('withdrawCodeMeta').textContent = '';
    document.getElementById('formRetirar').reset();
}

window.openModal = function(id) {
    if (id === 'modal-transferir') {
        document.getElementById('formTransferir').reset();
        document.getElementById('transferMode').value = 'NOVA_WALLET';
        syncTransferFieldsRequired();
        resetRecipientLookup();
    }
    if (id === 'modal-retirar') {
        resetWithdrawModal();
    }
    document.getElementById(id).classList.add('open');
};

window.closeModal = function(id) {
    document.getElementById(id).classList.remove('open');
};

// 5. ENVIAR (NOVAWALLET POR ID + VERIFICACIÓN DE USUARIO + FACTURA PNG / TRANSFERENCIA BANCARIA)
const transferModeSelect = document.getElementById('transferMode');
const transferWalletIdInput = document.getElementById('transferWalletId');
const recipientLookupBox = document.getElementById('recipientLookupBox');

transferModeSelect.addEventListener('change', () => {
    syncTransferFieldsRequired();
    resetRecipientLookup();
});

async function lookupWalletById(rawId) {
    const formattedId = formatWalletId(rawId);
    transferWalletIdInput.value = formattedId;

    if (!formattedId || formattedId.replace(/\s/g, '').length < 8) {
        verifiedRecipient = null;
        recipientLookupBox.className = 'recipient-check invalid';
        recipientLookupBox.textContent = 'Ingresa un ID de Wallet válido (ej. 8563 2557 2836).';
        return null;
    }

    if (userData && formattedId === userData.accountNumber) {
        verifiedRecipient = null;
        recipientLookupBox.className = 'recipient-check invalid';
        recipientLookupBox.textContent = 'Ese ID corresponde a tu propia Wallet.';
        return null;
    }

    recipientLookupBox.className = 'recipient-check empty';
    recipientLookupBox.textContent = 'Buscando usuario en NovaWallet...';

    try {
        const q = query(collection(db, 'wallets'), where('accountNumber', '==', formattedId));
        const snap = await getDocs(q);

        if (snap.empty) {
            verifiedRecipient = null;
            recipientLookupBox.className = 'recipient-check invalid';
            recipientLookupBox.textContent = 'No se encontró ninguna Wallet con ese ID.';
            return null;
        }

        const destDoc = snap.docs[0];
        const destData = destDoc.data();
        verifiedRecipient = {
            id: destDoc.id,
            username: destData.username,
            accountNumber: destData.accountNumber
        };

        recipientLookupBox.className = 'recipient-check valid';
        recipientLookupBox.textContent = `Usuario encontrado: @${destData.username} — ¿Es el destinatario correcto?`;
        return verifiedRecipient;
    } catch (err) {
        console.error('Error buscando ID de Wallet:', err);
        verifiedRecipient = null;
        recipientLookupBox.className = 'recipient-check invalid';
        recipientLookupBox.textContent = 'No se pudo verificar el ID de Wallet.';
        return null;
    }
}

document.getElementById('btnLookupWalletId').addEventListener('click', () => {
    lookupWalletById(transferWalletIdInput.value);
});

transferWalletIdInput.addEventListener('blur', () => {
    if (transferWalletIdInput.value.trim()) {
        lookupWalletById(transferWalletIdInput.value);
    }
});

function openInvoiceModal(invoice) {
    lastInvoiceData = invoice;
    document.getElementById('invoiceDateLabel').textContent = invoice.headerDate;
    document.getElementById('invAmount').textContent = formatMoney(invoice.amount);
    document.querySelector('.invoice-subtitle').textContent = invoice.subtitle || 'Comprobante NovaWallet';
    document.getElementById('invRecipient').textContent = `${invoice.recipientLabel} (${invoice.walletIdLabel})`;
    document.getElementById('invSender').textContent = `@${invoice.senderUsername}`;
    document.getElementById('invDate').textContent = invoice.shortDate;
    document.querySelector('.invoice-card-preview .invoice-row:nth-of-type(4) strong').textContent = invoice.channelLabel || 'NovaWallet';
    document.getElementById('invNote').textContent = invoice.note;
    document.getElementById('invTxCode').textContent = invoice.txCode;
    window.openModal('modal-factura');
}

function downloadInvoiceImage(invoice) {
    if (!invoice) return;

    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 940;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#9ca3af';
    ctx.font = 'bold 20px "Segoe UI", sans-serif';
    ctx.fillText(invoice.headerDate, 44, 56);

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(44, 84, canvas.width - 88, 800, 24);
    ctx.fill();

    ctx.fillStyle = '#eef2ff';
    ctx.beginPath();
    ctx.arc(104, 152, 28, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#111827';
    ctx.font = 'bold 24px "Segoe UI", sans-serif';
    ctx.fillText('→', 92, 160);

    ctx.font = 'bold 54px "Segoe UI", sans-serif';
    ctx.fillText(formatMoney(invoice.amount), 76, 240);

    ctx.fillStyle = '#6b7280';
    ctx.font = '22px "Segoe UI", sans-serif';
    ctx.fillText(invoice.subtitle || 'Comprobante NovaWallet', 76, 280);

    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(76, 315);
    ctx.lineTo(canvas.width - 76, 315);
    ctx.stroke();

    const rows = [
        ['Detalle / Destino', invoice.recipientLabel],
        ['ID / Código', invoice.walletIdLabel],
        ['Usuario', `@${invoice.senderUsername}`],
        ['Fecha', invoice.shortDate],
        ['Canal', invoice.channelLabel || 'NovaWallet'],
        ['Información', String(invoice.note || '').slice(0, 38)],
        ['Código de Transacción', invoice.txCode]
    ];

    let y = 370;
    rows.forEach(([label, value]) => {
        ctx.fillStyle = '#6b7280';
        ctx.font = '20px "Segoe UI", sans-serif';
        ctx.fillText(label, 76, y);

        ctx.fillStyle = '#111827';
        ctx.font = label === 'Código de Transacción'
            ? 'bold 20px monospace'
            : 'bold 20px "Segoe UI", sans-serif';
        const valStr = String(value || '');
        const textWidth = ctx.measureText(valStr).width;
        ctx.fillText(valStr, canvas.width - 76 - textWidth, y);

        y += 65;
    });

    const link = document.createElement('a');
    link.download = `Factura-NovaWallet-${invoice.txCode}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
}

document.getElementById('btnDownloadInvoice').addEventListener('click', () => {
    downloadInvoiceImage(lastInvoiceData);
    showToast('Factura descargada en PNG');
});

document.getElementById('formTransferir').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser || !userData) return;

    const mode = transferModeSelect.value;

    if (mode === 'NOVA_WALLET') {
        const amount = parseFloat(document.getElementById('transferNovaAmount').value);
        const note = document.getElementById('transferNovaNote').value.trim() || 'Envío NovaWallet';

        if (!amount || amount <= 0) {
            return showToast('Ingresa un monto válido');
        }
        if (amount > Number(userData.balance || 0)) {
            return showToast('Saldo insuficiente');
        }

        const recipient = verifiedRecipient || await lookupWalletById(transferWalletIdInput.value);
        if (!recipient) {
            return showToast('Verifica primero un ID de Wallet válido');
        }

        try {
            const dateNow = getFormattedDate();
            const shortDate = getInvoiceDateShort();
            const headerDate = getInvoiceHeaderDate();
            const txCode = generateTransactionCode();

            const outTx = {
                id: Date.now(),
                type: 'out',
                channel: 'wallet',
                channelLabel: 'NovaWallet',
                title: `Enviado a @${recipient.username}`,
                recipientLabel: `@${recipient.username}`,
                recipientAccountId: recipient.accountNumber,
                senderUsername: userData.username,
                detail: `ID: ${recipient.accountNumber} • ${note}`,
                amount,
                date: dateNow,
                shortDate,
                headerDate,
                txCode
            };

            const inTx = {
                id: Date.now() + 1,
                type: 'in',
                channel: 'wallet',
                channelLabel: 'NovaWallet',
                title: `Recibido de @${userData.username}`,
                recipientLabel: `@${userData.username}`,
                recipientAccountId: userData.accountNumber,
                senderUsername: recipient.username,
                detail: `ID origen: ${userData.accountNumber} • ${note}`,
                amount,
                date: dateNow,
                shortDate,
                headerDate,
                txCode
            };

            await updateDoc(doc(db, 'wallets', currentUser.uid), {
                balance: increment(-amount),
                transactions: arrayUnion(outTx)
            });

            await updateDoc(doc(db, 'wallets', recipient.id), {
                balance: increment(amount),
                transactions: arrayUnion(inTx)
            });

            window.closeModal('modal-transferir');
            e.target.reset();
            resetRecipientLookup();
            showToast(`Enviaste ${formatMoney(amount)} a @${recipient.username}`);
            openInvoiceModal(buildInvoiceFromTx(outTx));
        } catch (err) {
            console.error('Error al enviar a NovaWallet:', err);
            showToast('Error al enviar: ' + err.message);
        }
        return;
    }

    // Modo TRANSFERENCIA BANCARIA
    const bank = document.getElementById('transferBank').value;
    const accountNumber = document.getElementById('transferAccountNumber').value.trim();
    const cedula = document.getElementById('transferCedula').value.trim();
    const accountType = document.getElementById('transferAccountType').value;
    const amount = parseFloat(document.getElementById('transferBankAmount').value);
    const note = document.getElementById('transferBankNote').value.trim() || 'Transferencia bancaria';

    if (!bank || !accountNumber || !cedula || !accountType) {
        return showToast('Completa todos los datos bancarios');
    }
    if (!amount || amount <= 0) {
        return showToast('Ingresa un monto válido');
    }
    if (amount > Number(userData.balance || 0)) {
        return showToast('Saldo insuficiente');
    }

    try {
        const txCode = generateTransactionCode();
        const bankTx = {
            id: Date.now(),
            type: 'out',
            channel: 'bank',
            channelLabel: bank,
            title: `Envío ${bank} (${accountType})`,
            recipientLabel: `${bank} (${accountType})`,
            recipientAccountId: `Cta ${accountNumber} • CI ${cedula}`,
            senderUsername: userData.username,
            detail: `Cta: ${accountNumber} • CI: ${cedula} • ${note}`,
            amount,
            date: getFormattedDate(),
            shortDate: getInvoiceDateShort(),
            headerDate: getInvoiceHeaderDate(),
            txCode
        };

        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            balance: increment(-amount),
            transactions: arrayUnion(bankTx)
        });
        window.closeModal('modal-transferir');
        e.target.reset();
        showToast(`Enviaste ${formatMoney(amount)} por ${bank}`);
        openInvoiceModal(buildInvoiceFromTx(bankTx));
    } catch (err) {
        showToast('Error al enviar: ' + err.message);
    }
});

// 6. RETIRAR (PERSONA FISICA CON CODIGO DE 6 DIGITOS O CUENTA BANCARIA)
const withdrawMethodSelect = document.getElementById('withdrawMethod');
const withdrawPersonFields = document.getElementById('withdrawPersonFields');
const withdrawBankFields = document.getElementById('withdrawBankFields');
const withdrawalCodeBox = document.getElementById('withdrawalCodeBox');
const withdrawCodeDisplay = document.getElementById('withdrawCodeDisplay');
const withdrawCodeMeta = document.getElementById('withdrawCodeMeta');

withdrawMethodSelect.addEventListener('change', () => {
    const method = withdrawMethodSelect.value;
    generatedWithdrawCode = null;
    withdrawalCodeBox.style.display = 'none';
    withdrawCodeDisplay.textContent = '_ _ _ _ _ _';

    if (method === 'PERSONA_FISICA') {
        withdrawPersonFields.style.display = 'block';
        withdrawBankFields.style.display = 'none';
    } else if (method === 'CUENTA_BANCARIA') {
        withdrawPersonFields.style.display = 'none';
        withdrawBankFields.style.display = 'block';
    } else {
        withdrawPersonFields.style.display = 'none';
        withdrawBankFields.style.display = 'none';
    }
});

document.getElementById('btnNextWithdrawCode').addEventListener('click', () => {
    const staff = document.getElementById('withdrawStaff').value;
    const amount = parseFloat(document.getElementById('withdrawPersonAmount').value);

    if (!staff) {
        return showToast('Selecciona el personal disponible');
    }
    if (!amount || amount <= 0) {
        return showToast('Ingresa un monto válido para retirar');
    }
    if (!userData || amount > Number(userData.balance || 0)) {
        return showToast('Saldo insuficiente');
    }

    generatedWithdrawCode = generateSixDigitCode();
    withdrawCodeDisplay.textContent = generatedWithdrawCode.split('').join(' ');
    withdrawCodeMeta.textContent = `Personal: ${staff} • Monto: ${formatMoney(amount)}`;
    withdrawalCodeBox.style.display = 'block';
    showToast('Código de retiro de 6 dígitos generado');
});

document.getElementById('formRetirar').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser || !userData) return;

    const method = withdrawMethodSelect.value;
    if (!method) {
        return showToast('Selecciona un método de retiro');
    }

    if (method === 'PERSONA_FISICA') {
        const staff = document.getElementById('withdrawStaff').value;
        const amount = parseFloat(document.getElementById('withdrawPersonAmount').value);

        if (!staff) {
            return showToast('Selecciona el personal disponible');
        }
        if (!generatedWithdrawCode) {
            return showToast('Primero presiona Siguiente para generar el código de retiro');
        }
        if (!amount || amount <= 0 || amount > Number(userData.balance || 0)) {
            return showToast('Monto inválido o saldo insuficiente');
        }

        try {
            const txCode = generateTransactionCode();
            const personTx = {
                id: Date.now(),
                type: 'out',
                channel: 'withdraw',
                channelLabel: 'Retiro Persona Física',
                title: `Retiro Persona Física (${staff})`,
                recipientLabel: staff,
                recipientAccountId: `Código: ${generatedWithdrawCode}`,
                withdrawCode: generatedWithdrawCode,
                senderUsername: userData.username,
                detail: `Código retiro: ${generatedWithdrawCode}`,
                amount,
                date: getFormattedDate(),
                shortDate: getInvoiceDateShort(),
                headerDate: getInvoiceHeaderDate(),
                txCode
            };

            await updateDoc(doc(db, 'wallets', currentUser.uid), {
                balance: increment(-amount),
                transactions: arrayUnion(personTx)
            });
            const codeUsed = generatedWithdrawCode;
            window.closeModal('modal-retirar');
            resetWithdrawModal();
            showToast(`Retiro aprobado. Código: ${codeUsed}`);
            openInvoiceModal(buildInvoiceFromTx(personTx));
        } catch (err) {
            showToast('Error al retirar: ' + err.message);
        }
        return;
    }

    if (method === 'CUENTA_BANCARIA') {
        const accountNumber = document.getElementById('withdrawAccountNumber').value.trim();
        const cedula = document.getElementById('withdrawCedula').value.trim();
        const accountType = document.getElementById('withdrawAccountType').value;
        const amount = parseFloat(document.getElementById('withdrawBankAmount').value);

        if (!accountNumber || !cedula || !accountType) {
            return showToast('Completa Nº de cuenta, Cédula y tipo de cuenta');
        }
        if (!amount || amount <= 0 || amount > Number(userData.balance || 0)) {
            return showToast('Monto inválido o saldo insuficiente');
        }

        try {
            const txCode = generateTransactionCode();
            const bankWithdrawTx = {
                id: Date.now(),
                type: 'out',
                channel: 'withdraw',
                channelLabel: 'Retiro Bancario',
                title: `Retiro Cuenta Bancaria (${accountType})`,
                recipientLabel: `Cuenta ${accountType}`,
                recipientAccountId: `Cta ${accountNumber} • CI ${cedula}`,
                senderUsername: userData.username,
                detail: `Cta: ${accountNumber} • CI: ${cedula}`,
                amount,
                date: getFormattedDate(),
                shortDate: getInvoiceDateShort(),
                headerDate: getInvoiceHeaderDate(),
                txCode
            };

            await updateDoc(doc(db, 'wallets', currentUser.uid), {
                balance: increment(-amount),
                transactions: arrayUnion(bankWithdrawTx)
            });
            window.closeModal('modal-retirar');
            resetWithdrawModal();
            showToast(`Retiro de ${formatMoney(amount)} realizado`);
            openInvoiceModal(buildInvoiceFromTx(bankWithdrawTx));
        } catch (err) {
            showToast('Error al retirar: ' + err.message);
        }
    }
});

detectDevice();