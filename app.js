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

// Normaliza números locales de Ecuador (ej. 0939174354 -> +593939174354)
function normalizePhone(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.startsWith('09') && digits.length === 10) {
        digits = '593' + digits.slice(1);
    }
    return digits ? `+${digits}` : '';
}

// Regla: una mayúscula seguida de una minúscula + al menos uno de: @ # ~ €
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

function generateSixDigitCode() {
    return Math.floor(100000 + Math.random() * 900000).toString();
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
            transactions: []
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
    signOut(auth);
});

onAuthStateChanged(auth, (user) => {
    if (user) {
        currentUser = user;
        document.getElementById('authScreen').style.display = 'none';
        document.getElementById('appContainer').style.display = 'flex';
        listenWalletData(user.uid);
    } else {
        currentUser = null;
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

    const virtualCard = document.getElementById('virtualCard');
    const cardNumberDisplay = document.getElementById('cardNumberDisplay');
    const cardCvvDisplay = document.getElementById('cardCvvDisplay');
    const toggleCardBtn = document.getElementById('toggleCardDetailsBtn');
    const freezeCardBtn = document.getElementById('freezeCardBtn');

    if (showCardDetails) {
        cardNumberDisplay.textContent = userData.cardNumber;
        cardCvvDisplay.textContent = userData.cardCvv;
        toggleCardBtn.innerHTML = '<i class="ph ph-eye-slash"></i> Ocultar datos';
    } else {
        const last4 = String(userData.cardNumber || '').slice(-4);
        cardNumberDisplay.textContent = `•••• •••• •••• ${last4}`;
        cardCvvDisplay.textContent = '•••';
        toggleCardBtn.innerHTML = '<i class="ph ph-eye"></i> Mostrar datos';
    }

    if (userData.cardFrozen) {
        virtualCard.classList.add('frozen');
        freezeCardBtn.innerHTML = '<i class="ph ph-fire"></i> Desbloquear tarjeta';
    } else {
        virtualCard.classList.remove('frozen');
        freezeCardBtn.innerHTML = '<i class="ph ph-snowflake"></i> Bloquear tarjeta';
    }

    const txs = [...(userData.transactions || [])].reverse();
    renderTransactions('recentTransactionsList', txs.slice(0, 5));
    renderTransactions('fullTransactionsList', txs);
}

function renderTransactions(containerId, list) {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!list || list.length === 0) {
        container.innerHTML = '<div class="empty-state">Sin movimientos en tu Wallet.</div>';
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
            <div class="tx-amount ${tx.type === 'in' ? 'positive' : 'negative'}">
                ${tx.type === 'in' ? '+' : '-'}${formatMoney(tx.amount)}
            </div>
        </div>
    `).join('');
}

function getFormattedDate() {
    return new Date().toLocaleDateString('es-ES', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
}

document.getElementById('toggleBalanceBtn').addEventListener('click', () => {
    hideBalance = !hideBalance;
    renderWallet();
});

document.getElementById('toggleCardDetailsBtn').addEventListener('click', () => {
    showCardDetails = !showCardDetails;
    renderWallet();
});

document.getElementById('freezeCardBtn').addEventListener('click', async () => {
    if (!currentUser || !userData) return;
    const nextFrozen = !userData.cardFrozen;
    await updateDoc(doc(db, 'wallets', currentUser.uid), { cardFrozen: nextFrozen });
    showToast(nextFrozen ? 'Tarjeta bloqueada' : 'Tarjeta activa');
});

window.switchTab = function(tabName) {
    document.querySelectorAll('.nav-links li').forEach(li => {
        if (li.dataset.tab) li.classList.toggle('active', li.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-section').forEach(sec => {
        sec.classList.toggle('active', sec.id === `tab-${tabName}`);
    });
};

document.querySelectorAll('.nav-links li[data-tab]').forEach(item => {
    item.addEventListener('click', () => window.switchTab(item.dataset.tab));
});

window.openModal = function(id) {
    document.getElementById(id).classList.add('open');
};

window.closeModal = function(id) {
    document.getElementById(id).classList.remove('open');
};

// 5. RECARGAR WALLET
document.getElementById('formDepositar').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseFloat(document.getElementById('depositAmount').value);
    const method = document.getElementById('depositMethod').value;
    if (amount <= 0 || !currentUser) return;

    try {
        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            balance: increment(amount),
            transactions: arrayUnion({
                id: Date.now(),
                type: 'in',
                title: 'Recarga a Wallet',
                detail: method,
                amount,
                date: getFormattedDate()
            })
        });
        window.closeModal('modal-depositar');
        e.target.reset();
        showToast(`Recargaste ${formatMoney(amount)}`);
    } catch (err) {
        showToast('Error: ' + err.message);
    }
});

// 6. ENVIAR A OTRO USUARIO DE LA WALLET
document.getElementById('formTransferir').addEventListener('submit', async (e) => {
    e.preventDefault();
    const recipientUser = document.getElementById('transferRecipientUser').value.trim().toLowerCase();
    const amount = parseFloat(document.getElementById('transferAmount').value);
    const note = document.getElementById('transferNote').value.trim() || 'Envío Wallet';

    if (!currentUser || !userData) return;
    if (recipientUser === userData.username) {
        return showToast('No puedes enviarte saldo a tu mismo usuario');
    }
    if (amount > userData.balance) {
        return showToast('Saldo insuficiente');
    }

    try {
        const q = query(collection(db, 'wallets'), where('username', '==', recipientUser));
        const snap = await getDocs(q);

        if (snap.empty) {
            return showToast('Usuario destinatario no encontrado');
        }

        const destDoc = snap.docs[0];
        const destData = destDoc.data();
        const dateNow = getFormattedDate();

        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            balance: increment(-amount),
            transactions: arrayUnion({
                id: Date.now(),
                type: 'out',
                title: `Enviado a @${destData.username}`,
                detail: note,
                amount,
                date: dateNow
            })
        });

        await updateDoc(doc(db, 'wallets', destDoc.id), {
            balance: increment(amount),
            transactions: arrayUnion({
                id: Date.now() + 1,
                type: 'in',
                title: `Recibido de @${userData.username}`,
                detail: note,
                amount,
                date: dateNow
            })
        });

        window.closeModal('modal-transferir');
        e.target.reset();
        showToast(`Enviaste ${formatMoney(amount)} a @${destData.username}`);
    } catch (err) {
        showToast('Error al enviar: ' + err.message);
    }
});

// 7. RETIRAR SALDO
document.getElementById('formRetirar').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseFloat(document.getElementById('withdrawAmount').value);
    const dest = document.getElementById('withdrawBank').value.trim();

    if (!currentUser || !userData) return;
    if (amount > userData.balance) {
        return showToast('Saldo insuficiente');
    }

    try {
        await updateDoc(doc(db, 'wallets', currentUser.uid), {
            balance: increment(-amount),
            transactions: arrayUnion({
                id: Date.now(),
                type: 'out',
                title: `Retiro (${dest})`,
                detail: 'Retiro Wallet',
                amount,
                date: getFormattedDate()
            })
        });
        window.closeModal('modal-retirar');
        e.target.reset();
        showToast(`Retiro de ${formatMoney(amount)} realizado`);
    } catch (err) {
        showToast('Error al retirar: ' + err.message);
    }
});

detectDevice();