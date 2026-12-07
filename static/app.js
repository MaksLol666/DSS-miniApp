(function () {
'use strict';
let tg = null;
let initData = '';
let mirrorId = null;
function captureTelegram() {
  tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  initData = tg && tg.initData ? tg.initData : '';
  const pathParts = window.location.pathname.split('/');
  mirrorId = pathParts[1] === 'm' && pathParts[2] && Number.isInteger(Number(pathParts[2])) ? Number(pathParts[2]) : null;
  return !!tg;
}
function waitForTelegram(timeoutMs) {
  if (captureTelegram()) return Promise.resolve(true);
  return new Promise(resolve => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (captureTelegram()) { clearInterval(timer); resolve(true); }
      else if (Date.now() - started >= timeoutMs) { clearInterval(timer); resolve(false); }
    }, 50);
  });
}
const content = document.getElementById('content');
const state = {
  user: null, page: 'catalog', categories: [], products: [], cart: {items: [], promos: []},
  profile: null, club: null, clubActivities: null, adminClubTasks: [], adminClubConfig: null, adminClubCosmetics: [], orders: [], promos: [], favorites: [], top: [], topref: [], search: '', category: 0,
  delivery: 'pickup', reviewOrder: 0, leaderKind: 'buyers', adminTab: 'orders',
  adminProducts: [], adminOrders: [], adminUsers: [], adminPromos: [], adminReviews: [], adminStats: null, adminQuery: '', galleryProductId: 0, galleryIndex: 0, dssIdentity:null, publicDssProfile:null, supportTickets:[], adminSupportTickets:[], customerAnalytics:null, mirrorData:null, adminMirrors:[], adminMirrorSettings:null, adminMirrorEvents:[]
};
let toastTimer = 0;
let captchaPromise = null;
let captchaResolve = null;
let captchaReject = null;
let captchaWidget = null;
let captchaSiteKey = '';
let captchaScriptLoaded = false;

function esc(value) {
  return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function money(value) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Number(value || 0)) + ' ₽';
}
function collectRankReleaseDates(form) {
  const result = {};
  form.querySelectorAll('[data-rank-release]').forEach(input => { if (input.value) result[input.dataset.rankRelease] = input.value; });
  return result;
}
function rankReleaseFields(dates, publicDate) {
  const levels = (state.club && state.club.levels) || [];
  return '<div class="item-sub" style="margin-top:12px">Ранний доступ DSS CLUB · даты по МСК. Если дата ранга не задана, действует общая дата открытия.</div>' +
    '<label class="field-label">Общее открытие для всех</label><input class="field" type="datetime-local" name="public_release_at" value="' + esc(publicDate || '') + '">' +
    levels.map(level => '<label class="field-label">Открытие для ' + esc(level.title || level.code) + '</label><input class="field" type="datetime-local" data-rank-release="' + esc(level.code) + '" value="' + esc((dates || {})[level.code] || '') + '">').join('');
}
function applyClubTheme() {
  const cosmetics = (state.clubActivities && state.clubActivities.cosmetics) || [];
  const card = cosmetics.find(x => x.kind === 'card' && x.equipped);
  const root = document.documentElement;
  if (!card) {
    root.style.setProperty('--purple', '#aa91fa');
    root.style.setProperty('--purple-dark', '#29203f');
    root.style.removeProperty('--club-user-accent');
    return;
  }
  root.style.setProperty('--purple', card.card_accent || '#aa91fa');
  root.style.setProperty('--purple-dark', card.card_primary || '#29203f');
  root.style.setProperty('--club-user-accent', card.card_accent || '#aa91fa');
  document.body.dataset.clubTheme = card.key;
}
function dateText(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' });
}
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2700);
}
function haptic(type) {
  try { if (tg && tg.HapticFeedback) tg.HapticFeedback.impactOccurred(type || 'light'); } catch (_e) {}
}
function setupTelegram() {
  try {
    if (!tg) return;
    tg.ready();
    tg.expand();
    tg.setHeaderColor('#0b0b10');
    tg.setBackgroundColor('#0b0b10');
  } catch (_e) {}
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs || 15000);
  try {
    return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
  } catch (error) {
    if (controller.signal.aborted || (error && error.name === 'AbortError')) {
      throw new Error('Сервер не ответил за 15 секунд. Проверь соединение и попробуй ещё раз.');
    }
    throw new Error('Не удалось соединиться с сервером. Проверь интернет и попробуй ещё раз.');
  } finally {
    clearTimeout(timeout);
  }
}

async function api(path, options, allowCaptchaRetry) {
  const opts = options || {};
  const headers = Object.assign({}, opts.headers || {});
  if (initData) headers['X-Init-Data'] = initData;
  if (mirrorId) headers['X-Mirror-ID'] = String(mirrorId);
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetchWithTimeout(path, Object.assign({}, opts, { headers, credentials: 'include' }), 15000);
  const body = await response.json().catch(() => ({ detail: 'Сервер вернул неожиданный ответ.' }));
  if (response.status === 428 && body.detail === 'CAPTCHA_REQUIRED' && allowCaptchaRetry !== false) {
    await showCaptcha();
    return api(path, opts, false);
  }
  if (!response.ok) throw new Error(body.detail || ('Ошибка запроса (' + response.status + ').'));
  return body;
}

function showCaptcha() {
  if (captchaPromise) return captchaPromise;
  captchaPromise = new Promise((resolve, reject) => {
    captchaResolve = resolve;
    captchaReject = reject;
    const root = document.getElementById('modal-root');
    root.innerHTML = '<div class="modal-backdrop"><div class="modal"><h2>Проверка безопасности</h2><p>Для продолжения пройди проверку DDoS-Guard.</p><div id="captcha-widget"></div><div id="captcha-status"></div><div class="row"><button class="secondary" id="captcha-retry">Обновить</button><button class="secondary" id="captcha-close">Закрыть</button></div></div></div>';
    document.getElementById('captcha-close').onclick = function () {
      document.getElementById('modal-root').innerHTML = '';
      if (captchaReject) captchaReject(new Error('Проверка CAPTCHA отменена.'));
    };
    document.getElementById('captcha-retry').onclick = function () {
      const sdk = getCaptchaSdk();
      try {
        if (sdk && typeof sdk.reset === 'function' && captchaWidget !== null) {
          sdk.reset(captchaWidget);
        } else {
          mountCaptcha();
        }
      } catch (_e) { mountCaptcha(); }
    };
    fetchWithTimeout('/api/captcha/config', {}, 10000).then(r => r.json()).then(config => {
      if (!config.enabled || !config.site_key) {
        document.getElementById('captcha-status').textContent = 'CAPTCHA не настроена на сервере. Обратись к администратору.';
        return;
      }
      captchaSiteKey = config.site_key;
      window.initCaptcha = function () { captchaScriptLoaded = true; mountCaptcha(); };
      if (captchaScriptLoaded) mountCaptcha();
      else if (!document.getElementById('ddos-captcha-sdk')) {
        const script = document.createElement('script');
        script.id = 'ddos-captcha-sdk';
        script.src = 'https://captcha.ddos-guard.net/static/api.js?render=explicit&onload=initCaptcha';
        script.async = true;
        script.defer = true;
        script.onerror = function () {
          const status = document.getElementById('captcha-status');
          if (status) status.textContent = 'Не получилось загрузить проверку CAPTCHA. Попробуй снова.';
        };
        document.head.appendChild(script);
      }
    }).catch(() => {
      const status = document.getElementById('captcha-status');
      if (status) status.textContent = 'Не удалось получить настройки CAPTCHA.';
    });
  }).finally(() => {
    captchaPromise = null;
    captchaResolve = null;
    captchaReject = null;
  });
  return captchaPromise;
}
function getCaptchaSdk() {
  const apiObject = window.ddgcaptcha;
  if (apiObject && typeof apiObject.ready === 'function' && typeof apiObject.render === 'function') {
    return apiObject;
  }
  return null;
}

function mountCaptcha() {
  const target = document.getElementById('captcha-widget');
  if (!target) return;
  const sdk = getCaptchaSdk();
  const status = document.getElementById('captcha-status');
  if (!sdk) {
    if (status) status.textContent = 'API dCAPTCHA не найден. Проверь загрузку https://captcha.ddos-guard.net/static/api.js.';
    return;
  }

  sdk.ready(() => {
    const currentTarget = document.getElementById('captcha-widget');
    if (!currentTarget) return;
    try {
      currentTarget.innerHTML = '';
      const onSuccess = function (token) {
        api('/api/captcha/verify', { method: 'POST', body: JSON.stringify({ token }) }, false).then(() => {
          const done = captchaResolve;
          document.getElementById('modal-root').innerHTML = '';
          if (done) done(true);
        }).catch(error => {
          const currentStatus = document.getElementById('captcha-status');
          if (currentStatus) currentStatus.textContent = error.message || 'Проверка не пройдена.';
          try { if (captchaWidget !== null) sdk.reset(captchaWidget); } catch (_e) {}
        });
      };
      captchaWidget = sdk.render('captcha-widget', {
        sitekey: captchaSiteKey,
        callback: onSuccess
      });
    } catch (error) {
      if (status) status.textContent = 'Не удалось показать CAPTCHA: ' + error.message;
    }
  });
}

function renderHeader() {
  const name = state.user ? (state.user.username || ('ID ' + state.user.user_id)) : 'DSS STORE';
  const initial = String(name).replace('@', '').trim().charAt(0).toUpperCase() || 'D';
  return '<div class="brand"><div class="logo">DSS</div><div><div class="brand-name">DEAD SMOKE STORE</div><div class="brand-sub">Магазин · Mini App</div></div></div>' +
    '<button class="user-chip" data-action="go" data-page="profile"><span class="avatar">' + esc(initial) + '</span><span class="user-name">' + esc(name) + '</span></button>';
}
function renderNav() {
  const tabs = [['catalog', '⌂', 'Каталог'], ['cart', '▣', 'Корзина'], ['orders', '◷', 'Заказы'], ['support', '💬', 'Поддержка'], ['profile', '◉', 'Профиль']];
  let html = '<div class="nav-inner">';
  for (const tab of tabs) {
    html += '<button class="nav-button ' + (state.page === tab[0] ? 'active' : '') + '" data-action="go" data-page="' + tab[0] + '"><span class="nav-icon">' + tab[1] + '</span><span>' + tab[2] + '</span>' +
      (tab[0] === 'cart' && state.cart.items && state.cart.items.length ? '<span class="nav-badge">' + state.cart.items.reduce((sum, item) => sum + Number(item.quantity || 1), 0) + '</span>' : '') + '</button>';
  }
  return html + '</div>';
}
function applyClubTheme() {
  const tone = clubLevelMeta(state.club && state.club.level_title).tone;
  document.documentElement.dataset.clubTheme = tone;
  try {
    if (tg) {
      const colors = { member: '#0b0b16', active: '#07140f', premium: '#100817', vip: '#171006', legend: '#17070d', ambassador: '#100819' };
      const color = colors[tone] || '#0b0b16';
      tg.setHeaderColor(color);
      tg.setBackgroundColor(color);
    }
  } catch (_e) {}
}
function render() {
  applyClubTheme();
  document.getElementById('topbar').innerHTML = renderHeader();
  const nav = document.getElementById('bottomnav');
  nav.innerHTML = renderNav();
  nav.hidden = false;
  if (!state.user) { content.innerHTML = '<div class="loading"><i class="spinner"></i><span>Проверяем Telegram…</span></div>'; return; }
  if (state.user.is_banned) { content.innerHTML = '<div class="empty"><div class="empty-emoji">⛔</div><b>Доступ ограничен</b><p>Администратор заблокировал этот аккаунт.</p></div>'; return; }
  const pages = {
    catalog: renderCatalog, cart: renderCart, checkout: renderCheckout, orders: renderOrders,
    profile: renderProfile, mirrors: renderMirrors, club: renderClub, favorites: renderFavorites, promos: renderPromos, leaders: renderLeaders, admin: renderAdmin, support:renderSupport, achievements:renderAchievements, dssid:renderDssId, showcase:renderShowcase
  };
  content.innerHTML = (pages[state.page] || renderCatalog)();
  if (state.page === 'admin' && state.adminTab === 'club') updateExclusiveCardPreview(document.getElementById('exclusive-card-form'));
  content.classList.remove('dss-page-enter');
  void content.offsetWidth;
  content.classList.add('dss-page-enter');
  if (state.page === 'catalog') renderProductGrid();
}
function productSymbol(product) {
  const category = state.categories.find(c => c.id === product.category_id);
  const name = category ? category.name.toLowerCase() : '';
  if (name.includes('устрой')) return '▰';
  if (name.includes('расход')) return '✦';
  if (name.includes('пласт')) return '♫';
  if (name.includes('снюс')) return '◉';
  if (name.includes('набор')) return '✧';
  return '◈';
}
function renderProductGrid() {
  const grid = document.getElementById('product-grid');
  if (!grid) return;
  const products = state.products.filter(p => {
    const matchesCategory = !state.category || p.category_id === state.category;
    const term = state.search.trim().toLowerCase();
    return matchesCategory && (!term || (p.brand + ' ' + p.flavor + ' ' + (p.description || '')).toLowerCase().includes(term));
  });
  if (!products.length) {
    grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><div class="empty-emoji">⌕</div>По этому запросу товаров нет.</div>';
    return;
  }
  grid.innerHTML = products.map(p => {
    const inCart = (state.cart.items || []).find(i => i.product_id === p.id);
    const isFavorite = state.favorites.some(x => x.id === p.id);
    return '<article class="product-card"><div class="product-art">' + (p.images && p.images.length ? '<img src="' + esc(p.images[0]) + '" alt="' + esc(p.brand) + '" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover;border-radius:14px">' : '<span class="product-symbol">' + productSymbol(p) + '</span>') + '<span class="product-no">№ ' + esc(p.number) + '</span><button class="favorite-toggle" data-action="favorite-toggle" data-id="' + p.id + '" aria-label="' + (isFavorite ? 'Убрать из избранного' : 'В избранное') + '">' + (isFavorite ? '♥' : '♡') + '</button><span class="stock-dot"></span></div>' +
      '<div class="product-body"><div class="product-brand">' + esc(p.brand) + '</div><div class="product-flavor">' + esc(p.flavor) + '</div>' + (p.description ? '<div class="product-description-preview">' + esc(p.description) + '</div><button class="mini-link product-details-link" data-action="product-details" data-id="' + p.id + '">Подробнее о товаре →</button>' : '') + (p.images && p.images.length ? '<button class="mini-link" data-action="view-product" data-id="' + p.id + '" style="margin-top:5px">Фотографии · ' + p.images.length + '</button>' : '') + '<div class="item-sub" style="margin-top:6px">В наличии: ' + Number(p.stock_qty || 0) + ' шт.</div><div class="product-foot"><div class="price">' + money(p.price) + '</div>' +
      (inCart ? '<span class="muted">В корзине: ' + Number(inCart.quantity || 1) + '</span>' : '') +
      '<button class="add-button" data-action="add-cart" data-id="' + p.id + '" aria-label="Добавить в корзину" ' + (inCart && Number(inCart.quantity || 1) >= Number(p.stock_qty || 0) ? 'disabled' : '') + '>+</button></div></div></article>';
  }).join('');
}
function renderProductDetails(productId) {
  const product = state.products.find(p => p.id === Number(productId));
  if (!product) return;
  const root = document.getElementById('modal-root');
  const image = product.images && product.images.length
    ? '<button class="product-details-image" data-action="view-product" data-id="' + product.id + '" aria-label="Открыть фотографии"><img src="' + esc(product.images[0]) + '" alt="' + esc(product.brand) + '" loading="lazy" decoding="async"><span>Фото · ' + product.images.length + '</span></button>'
    : '';
  root.innerHTML = '<div class="modal-backdrop" data-gallery-backdrop><div class="modal product-details-modal" role="dialog" aria-modal="true" aria-label="Описание товара"><div class="row"><div><div class="eyebrow">DEAD SMOKE STORE · № ' + esc(product.number) + '</div><b class="product-details-title">' + esc(product.brand) + '</b><div class="item-sub">' + esc(product.flavor) + '</div></div><button class="mini-link" data-action="gallery-close">Закрыть ✕</button></div>' + image + '<div class="product-details-heading">Описание товара</div><div class="product-description-full">' + esc(product.description || 'Описание пока не добавлено.') + '</div><div class="row product-details-footer"><b class="price">' + money(product.price) + '</b><button class="primary product-details-add" data-action="add-cart" data-id="' + product.id + '">В корзину</button></div></div></div>';
}
function renderProductGallery(productId) {
  const product = state.products.find(p => p.id === Number(productId));
  if (!product || !product.images || !product.images.length) return;
  state.galleryProductId = product.id;
  state.galleryIndex = Math.max(0, Math.min(state.galleryIndex, product.images.length - 1));
  const index = state.galleryIndex;
  const root = document.getElementById('modal-root');
  root.innerHTML = '<div class="modal-backdrop" data-gallery-backdrop><div class="modal" role="dialog" aria-modal="true" aria-label="Фотографии товара" style="max-height:90vh;overflow-y:auto"><div class="row"><b>' + esc(product.brand) + ' — ' + esc(product.flavor) + '</b><button class="mini-link" data-action="gallery-close">Закрыть ✕</button></div><div style="margin-top:12px;background:#111;border-radius:14px;overflow:hidden"><img src="' + esc(product.images[index]) + '" alt="' + esc(product.brand) + ', фото ' + (index + 1) + '" style="display:block;width:100%;max-height:62vh;object-fit:contain"></div><div class="row" style="justify-content:space-between;margin-top:10px"><button class="secondary" data-action="gallery-prev" ' + (index === 0 ? 'disabled' : '') + '>← Назад</button><span class="muted">' + (index + 1) + ' / ' + product.images.length + '</span><button class="secondary" data-action="gallery-next" ' + (index >= product.images.length - 1 ? 'disabled' : '') + '>Далее →</button></div>' + (product.images.length > 1 ? '<div class="row" style="gap:7px;overflow-x:auto;margin-top:12px">' + product.images.map((url, n) => '<button data-action="gallery-select" data-index="' + n + '" aria-label="Фото ' + (n + 1) + '" style="padding:2px;border:2px solid ' + (n === index ? '#a855f7' : 'transparent') + ';background:transparent;border-radius:9px;flex:0 0 auto"><img src="' + esc(url) + '" alt="" style="width:58px;height:58px;object-fit:cover;border-radius:7px;display:block"></button>').join('') + '</div>' : '') + '</div></div>';
}
function renderCatalog() {
  let chips = '<button class="chip ' + (!state.category ? 'active' : '') + '" data-action="category" data-id="0">Все товары</button>';
  for (const c of state.categories) chips += '<button class="chip ' + (state.category === c.id ? 'active' : '') + '" data-action="category" data-id="' + c.id + '">' + esc(c.name) + '</button>';
  return '<section class="hero"><div class="eyebrow">DEAD SMOKE STORE / 01</div><h1>Твой выбор.<br>Твой стиль.</h1><p>Каталог магазина — выбирай товары, собирай корзину и оформляй заказ в пару нажатий.</p><div class="hero-line"><span class="hero-note">' + state.products.length + ' позиций в наличии</span><button class="ghost-button" data-action="go" data-page="cart">Корзина →</button></div></section>' +
    '<div class="section-head"><div><h2 class="section-title">Каталог</h2><div class="section-sub">Найди то, что нужно</div></div></div>' +
    '<div class="search-wrap"><span>⌕</span><input id="catalog-search" class="search" placeholder="Поиск по бренду или вкусу" value="' + esc(state.search) + '" autocomplete="off"></div>' +
    '<div class="chip-list">' + chips + '</div><div id="product-grid" class="product-grid"></div>';
}
function renderCart() {
  const cart = state.cart || { items: [], promos: [] };
  if (!cart.items || !cart.items.length) return '<div class="section-head"><div><h1 class="section-title">Корзина</h1><div class="section-sub">Тут появятся выбранные товары</div></div></div><div class="empty"><div class="empty-emoji">▣</div><b>Пока пусто</b><p>Добавь товар из каталога.</p><button class="primary" data-action="go" data-page="catalog" style="margin-top:10px">Перейти в каталог</button></div>';
  const items = cart.items.map(i => '<div class="item-row"><div class="item-thumb">◈</div><div class="item-info"><div class="item-title">' + esc(i.brand) + '</div><div class="item-sub">' + esc(i.flavor) + '</div><div class="item-sub">В наличии: ' + Number(i.stock_qty || 0) + ' шт.</div></div><div style="text-align:right"><b>' + money(i.price * Number(i.quantity || 1)) + '</b><div class="row" style="justify-content:flex-end;gap:7px;margin-top:6px"><button class="small-button" data-action="decrease-cart" data-id="' + i.product_id + '" ' + (Number(i.quantity || 1) <= 1 ? 'disabled' : '') + '>−</button><b>' + Number(i.quantity || 1) + ' шт.</b><button class="small-button" data-action="increase-cart" data-id="' + i.product_id + '" ' + (Number(i.quantity || 1) >= Number(i.stock_qty || 0) ? 'disabled' : '') + '>+</button></div><button class="mini-link" data-action="remove-cart" data-id="' + i.product_id + '">Убрать</button></div></div>').join('');
  const promos = (cart.promos || []).map(p => '<div class="summary-line"><span class="discount">🎟 ' + esc(p.code) + ' · ' + (p.kind === 'percent' ? esc(p.amount) + '%' : '−' + money(p.amount)) + '</span><span class="muted">' + (p.target_type === 'product' ? 'на товар' : p.target_type === 'category' ? 'на категорию' : 'на всё') + (p.applicable === false ? ' · условия не выполнены' : ' · активно') + '</span><button class="mini-link" data-action="remove-cart-promo" data-code="' + esc(p.code) + '">Убрать</button></div>').join('');
  return '<div class="section-head"><div><h1 class="section-title">Корзина</h1><div class="section-sub">' + cart.items.reduce((sum, i) => sum + Number(i.quantity || 1), 0) + ' шт. товаров</div></div><button class="mini-link" data-action="clear-cart">Очистить</button></div>' +
    '<div class="card">' + items + '</div><div class="card"><div class="row"><b>DSS CLUB</b><span class="muted">100 DCP = 1 ₽</span></div><div class="item-sub">Баланс: ' + Number(cart.club_balance || 0) + ' DCP · Фиксированная скидка по корзине: ' + money(cart.club_discount_offer || 0) + '</div><div class="item-sub">Подходящие товары: ' + money(cart.club_eligible_subtotal || 0) + '</div>' + (Number(cart.club_points || 0) > 0 ? '<div class="summary-line"><b>Списывается ' + Number(cart.club_points) + ' DCP</b><b class="discount">−' + money(cart.club_discount) + '</b></div><button class="secondary full-button" data-action="remove-club-dcp" type="button">Отменить списание DCP</button>' : (cart.club_can_redeem ? '<button class="secondary full-button" data-action="use-club-dcp" type="button">Получить скидку ' + money(cart.club_discount_offer) + ' ₽ за ' + Number(cart.club_required_points || 0) + ' DCP</button>' : '<button class="secondary full-button" type="button" disabled>Клубная скидка недоступна</button><div class="item-sub">' + esc(cart.club_unavailable_reason || 'Условия обмена не выполнены.') + '</div>')) + '<div class="item-sub">Участвуют товары от ' + Number(cart.club_min_product_price || 500) + '₽. Клубная скидка не суммируется с обычными промокодами.</div></div>' + '<div class="card"><div class="row"><b>Промокод</b><span class="muted">до 2 на заказ</span></div><form id="promo-form"><label class="field-label">Код скидки</label><div class="row"><input class="field" name="code" maxlength="16" required placeholder="Например, DSS2026"><button class="secondary" type="submit">Применить</button></div></form>' +
    promos + '<div class="summary-line"><span>Сумма товаров</span><b>' + money(cart.subtotal) + '</b></div><div class="summary-line"><span>Процентная скидка</span><span class="discount">−' + money(cart.percent_discount_amount || 0) + '</span></div><div class="summary-line"><span>Скидка фиксированная</span><span class="discount">−' + money(cart.fixed_discount) + '</span></div>' + (Number(cart.club_discount || 0) > 0 ? '<div class="summary-line"><span>Скидка DSS CLUB</span><span class="discount">−' + money(cart.club_discount) + '</span></div>' : '') + '<div class="summary-line total"><span>Итого без доставки</span><span>' + money(cart.total) + '</span></div><button class="primary" data-action="go" data-page="checkout" style="margin-top:10px">Оформить заказ →</button></div>';
}
function renderCheckout() {
  const cart = state.cart || { items: [], total: 0 };
  const cdek = state.delivery === 'cdek';
  if (!cart.items || !cart.items.length) return '<div class="empty">Корзина пуста. <button class="mini-link" data-action="go" data-page="catalog">Открыть каталог</button></div>';
  return '<div class="section-head"><div><h1 class="section-title">Оформление</h1><div class="section-sub">Заказ отправится администратору на подтверждение</div></div></div><form id="checkout-form"><div class="card"><b>Способ получения</b>' +
    '<label class="delivery-option ' + (!cdek ? 'selected' : '') + '"><input type="radio" name="delivery" value="pickup" ' + (!cdek ? 'checked' : '') + '><span><span class="option-title">🏠 Самовывоз</span><div class="option-desc">Без дополнительной платы</div></span></label>' +
    '<label class="delivery-option ' + (cdek ? 'selected' : '') + '"><input type="radio" name="delivery" value="cdek" ' + (cdek ? 'checked' : '') + '><span><span class="option-title">🚚 Доставка СДЭК</span><div class="option-desc">Доплата 500 ₽</div></span></label>' +
    (cdek ? '<label class="field-label">ФИО получателя</label><input name="delivery_name" class="field" required minlength="3" maxlength="128" autocomplete="name" placeholder="Иван Иванов"><label class="field-label">Телефон</label><input name="delivery_phone" class="field" required maxlength="32" autocomplete="tel" placeholder="+7…"><label class="field-label">Город, адрес или пункт СДЭК</label><textarea name="delivery_address" class="field" required minlength="5" maxlength="512" placeholder="Город, адрес или код пункта выдачи"></textarea>' : '') +
    '</div><div class="card"><div class="summary-line"><span>Сумма товаров</span><b>' + money(cart.subtotal) + '</b></div>' + (Number(cart.percent_discount_amount || 0) + Number(cart.fixed_discount || 0) > 0 ? '<div class="summary-line"><span>Скидка по промокодам</span><span class="discount">−' + money(Number(cart.percent_discount_amount || 0) + Number(cart.fixed_discount || 0)) + '</span></div>' : '') + (Number(cart.club_discount || 0) > 0 ? '<div class="summary-line"><span>Скидка DSS CLUB</span><span class="discount">−' + money(cart.club_discount) + '</span></div>' : '') + '<div class="summary-line"><span>К оплате за товары</span><b>' + money(cart.total) + '</b></div><div class="summary-line"><span>Доставка</span><b>' + (cdek ? money(500) : 'Бесплатно') + '</b></div><div class="summary-line total"><span>К оплате</span><span>' + money(Number(cart.total) + (cdek ? 500 : 0)) + '</span></div><button class="primary" type="submit" style="margin-top:12px">Подтвердить заказ</button><button class="secondary" type="button" data-action="go" data-page="cart" style="width:100%;margin-top:9px">Вернуться в корзину</button></div></form>';
}
function statusInfo(status) {
  const map = {accepted:['pending','Принят'], assembling:['pending','В сборке'], assembled:['pending','Собран'], in_transit:['pending','В пути'], completed:['approved','Выполнен'], rejected:['rejected','Отклонён'], pending:['pending','Принят'], approved:['approved','Выполнен']};
  return map[status] || ['pending','Обрабатывается'];
}
function renderFavorites() {
  if (!state.favorites.length) return '<div class="section-head"><div><h1 class="section-title">Избранное</h1><div class="section-sub">Товары, которые ты сохранил</div></div></div><div class="empty"><div class="empty-emoji">♡</div>Здесь пока пусто.<p>Нажимай на сердечко в карточке товара, чтобы сохранить понравившееся.</p><button class="primary" data-action="go" data-page="catalog">Открыть каталог</button></div>';
  return '<div class="section-head"><div><h1 class="section-title">Избранное</h1><div class="section-sub">' + state.favorites.length + ' сохранённых товаров</div></div><button class="mini-link" data-action="reload-favorites">Обновить</button></div><div class="card">' + state.favorites.map(p => '<div class="item-row"><div class="item-thumb">' + (p.images && p.images.length ? '<img src="' + esc(p.images[0]) + '" alt="" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover;border-radius:10px">' : '♡') + '</div><div class="item-info"><div class="item-title">' + esc(p.brand) + '</div><div class="item-sub">' + esc(p.flavor) + ' · ' + (p.in_stock ? 'В наличии: ' + p.stock_qty + ' шт.' : 'Нет в наличии') + '</div><div class="price">' + money(p.price) + '</div></div><button class="small-button" data-action="add-cart" data-id="' + p.id + '" ' + (!p.in_stock || !p.stock_qty ? 'disabled' : '') + '>В корзину</button><button class="mini-link" data-action="favorite-toggle" data-id="' + p.id + '" aria-label="Убрать из избранного">♥</button></div>').join('') + '</div>';
}
function renderOrders() {
  if (!state.orders.length) return '<div class="section-head"><div><h1 class="section-title">Мои заказы</h1><div class="section-sub">История покупок</div></div></div><div class="empty"><div class="empty-emoji">◷</div>Заказов пока нет.<p>Оформленный заказ появится здесь.</p><button class="primary" data-action="go" data-page="catalog">В каталог</button></div>';
  return '<div class="section-head"><div><h1 class="section-title">Мои заказы</h1><div class="section-sub">Последние оформленные заказы</div></div><button class="mini-link" data-action="reload-orders">Обновить</button></div>' +
    state.orders.map(o => {
      const st = statusInfo(o.status);
      const items = (o.items || []).map(i => '<div class="summary-line"><span>' + esc(i.brand) + ' — ' + esc(i.flavor) + ' × ' + Number(i.quantity || 1) + '</span><span>' + money(i.price * Number(i.quantity || 1)) + '</span></div>').join('');
      let review = '';
      if (o.status === 'completed' && !o.has_review) {
        if (state.reviewOrder === o.id) review = '<form id="review-form" data-order-id="' + o.id + '"><label class="field-label">Оценка</label><select class="field" name="rating"><option value="5">5 — Отлично</option><option value="4">4 — Хорошо</option><option value="3">3 — Нормально</option><option value="2">2 — Плохо</option><option value="1">1 — Очень плохо</option></select><label class="field-label">Отзыв</label><textarea class="field" name="text" required minlength="3" maxlength="2048" placeholder="Расскажи о покупке"></textarea><label class="field-label">Фотография (необязательно)</label><label class="file-picker">📷 Прикрепить фото<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"><span class="file-picker-hint">JPG, PNG или WEBP · до 5 МБ</span></label><button class="primary" type="submit" style="margin-top:10px">Отправить отзыв</button></form>';
        else review = '<button class="secondary" data-action="write-review" data-id="' + o.id + '" style="width:100%;margin-top:10px">Оставить отзыв</button>';
      } else if (o.has_review) review = '<div class="item-sub">Спасибо за отзыв 💚</div>';
      const history = (o.status_history || []).map(h => '<div class="item-sub">✓ ' + esc(statusInfo(h.status)[1]) + ' · ' + dateText(h.changed_at) + '</div>').join('');
      return '<article class="list-card"><div class="row"><b>' + esc(o.order_number || ('DSS-' + String(o.id).padStart(6, '0'))) + '</b><span class="status ' + st[0] + '">' + st[1] + '</span></div><div class="item-sub" style="margin:6px 0 11px">' + dateText(o.created_at) + ' · ' + (o.delivery_type === 'cdek' ? 'Доставка' : 'Самовывоз') + '</div>' + items + '<div class="summary-line total"><span>Итого</span><span>' + money(o.total) + '</span></div>' + (Number(o.dcp_spent || 0) > 0 ? '<div class="item-sub">Скидка DSS CLUB: −' + money(o.club_discount) + ' · списано ' + Number(o.dcp_spent) + ' DCP</div>' : '') + (history ? '<div class="divider"></div><div class="item-sub">История статусов</div>' + history : '') + review + '</article>';
    }).join('');
}
function renderProfile() {
  const p = state.profile || {};
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.username || ('ID ' + p.user_id);
  const initial = String(name).trim().charAt(0).toUpperCase() || 'D';
  const profileCosmetics = (state.clubActivities && state.clubActivities.cosmetics) || [];
  const profileAvatar = profileCosmetics.find(x => x.kind === 'avatar' && x.equipped);
  const profileBadge = profileCosmetics.find(x => x.kind === 'badge' && x.equipped);
  const profileFrame = profileCosmetics.find(x => x.kind === 'frame' && x.equipped);
  const profileEffect = profileCosmetics.find(x => x.kind === 'effect' && x.equipped);
  const avatarUrl = profileAvatar && profileAvatar.image_url ? profileAvatar.image_url : p.photo_url;
  const avatar = profileAvatar
    ? (profileAvatar.image_url ? '<img src="' + esc(profileAvatar.image_url) + '" alt="" class="profile-avatar-image">' : '<span class="profile-avatar-glyph">' + esc(profileAvatar.icon || '✦') + '</span>')
    : (avatarUrl ? '<img src="' + esc(avatarUrl) + '" alt="" class="profile-avatar-image">' : esc(initial));
  const rainbowFrame = !!(profileFrame && String(profileFrame.card_accent || '').toLowerCase() === 'rainbow');
  const avatarDecoration = (profileEffect ? 'filter:drop-shadow(0 0 10px #c084fc);' : '') +
    (profileFrame && !rainbowFrame ? '--avatar-frame-accent:' + esc(profileFrame.card_accent || '#c49aff') + ';--avatar-frame-secondary:' + esc(profileFrame.card_primary || '#241333') + ';' : '');
  const avatarFrameClass = profileFrame ? ' has-avatar-frame avatar-frame-' + (rainbowFrame ? 'rainbow' : esc(profileFrame.card_animation || 'pulse')) : '';
  const avatarBadge = profileBadge ? '<span title="' + esc(profileBadge.title) + '" class="profile-avatar-badge">' + esc(profileBadge.icon || '✦') + '</span>' : '';
  return '<div class="section-head"><div><h1 class="section-title">Личный кабинет</h1><div class="section-sub">Твой профиль в Dead Smoke Store</div></div></div>' +
    '<div class="card"><div class="profile-head"><div class="profile-avatar' + avatarFrameClass + '" style="position:relative;' + avatarDecoration + '">' + avatar + avatarBadge + '</div><div><div class="profile-name">' + esc(name) + '</div><div class="item-sub">' + (p.telegram_username ? '@' + esc(String(p.telegram_username).replace('@','')) + ' · ' : '') + 'Telegram ID: ' + esc(p.user_id) + '</div></div></div><div class="divider"></div><div class="metric-grid"><div class="metric"><div class="metric-value">' + money(p.balance) + '</div><div class="metric-label">Всего потрачено</div></div><div class="metric"><div class="metric-value">' + esc(p.orders_count || 0) + '</div><div class="metric-label">Выполнено заказов</div></div><div class="metric"><div class="metric-value">' + state.favorites.length + '</div><div class="metric-label">В избранном</div></div><div class="metric"><div class="metric-value">' + esc(p.active_promos || 0) + '</div><div class="metric-label">Активных промокодов</div></div></div></div>' +
    '<div class="section-head"><h2 class="section-title">DSS CLUB</h2></div><div class="card" style="background:linear-gradient(135deg,#211334,#111019);border:1px solid #59358a"><div class="row" style="justify-content:space-between"><div><div class="eyebrow" style="color:#c4a5fd">MEMBERSHIP PROGRAM</div><div class="profile-name" style="color:#fff">Твой клубный профиль</div><div class="item-sub">Баллы, уровни и достижения</div></div><div style="font-size:30px;color:#c4a5fd">✦</div></div><button class="primary full-button" data-action="go" data-page="club" style="margin-top:12px">Открыть DSS CLUB →</button></div><div class="section-head"><h2 class="section-title">DSS MIRRORS</h2></div><div class="card"><button class="secondary full-button" data-action="go" data-page="mirrors">Мои зеркала и подключение →</button></div><div class="section-head"><h2 class="section-title">DSS ID · Личная витрина</h2></div><div class="card"><button class="secondary full-button" data-action="go" data-page="dssid">🪪 Мой DSS ID →</button><button class="secondary full-button" data-action="go" data-page="dssid">🔎 Найти участника →</button><button class="secondary full-button" data-action="go" data-page="showcase">✦ Настроить DSS SHOWCASE →</button><button class="secondary full-button" data-action="go" data-page="achievements">🏆 Витрина достижений →</button></div><div class="section-head"><h2 class="section-title">Мой магазин</h2></div><div class="card"><button class="secondary full-button" data-action="go" data-page="orders">📦 История и статусы заказов →</button><button class="secondary full-button" data-action="go" data-page="favorites">♡ Избранные товары (' + state.favorites.length + ') →</button><button class="secondary full-button" data-action="go" data-page="promos">🎟 Мои персональные промокоды →</button><div class="divider"></div><b>🏆 Рейтинги сообщества</b><button class="secondary full-button" data-action="leaders" data-kind="buyers">🥇 Топ покупателей →</button><button class="secondary full-button" data-action="leaders" data-kind="refs">👥 Топ реферов →</button>' +
    (p.ref_link ? '<div class="divider"></div><b>Пригласить друга</b><div class="item-sub">Поделись ссылкой на магазин</div><div class="row" style="margin-top:12px"><input class="field" id="ref-link" readonly value="' + esc(p.ref_link) + '" style="min-width:0;font-size:11px"><button class="secondary" data-action="copy-ref">Копировать</button></div><button class="secondary" data-action="share-ref" style="width:100%;margin-top:10px">Поделиться ссылкой</button>' : '') +
    (state.user && state.user.is_admin ? '<div class="divider"></div><button class="primary" data-action="go" data-page="admin">🛠 Открыть админ-панель</button>' : '') + '</div>';
}

function clubLevelMeta(title) {
  const key = String(title || 'MEMBER').toUpperCase().replace(/[^A-Z]/g, '');
  const map = {
    MEMBER: { icon: '◇', label: 'STARTER', tone: 'member' },
    ACTIVE: { icon: '✦', label: 'ACTIVE', tone: 'active' },
    PREMIUM: { icon: '♛', label: 'PREMIUM', tone: 'premium' },
    VIP: { icon: '♛', label: 'VIP', tone: 'vip' },
    LEGEND: { icon: '♜', label: 'LEGEND', tone: 'legend' },
    AMBASSADOR: { icon: '♕', label: 'AMBASSADOR', tone: 'ambassador' }
  };
  return map[key] || map.MEMBER;
}
function clubRewardMeta(points) {
  const value = Number(points || 0);
  if (value >= 1500) return { icon: '✹', tone: 'mythic' };
  if (value >= 1000) return { icon: '⬡', tone: 'frame' };
  if (value >= 500) return { icon: '▣', tone: 'card' };
  if (value >= 250) return { icon: '✧', tone: 'title' };
  return { icon: '✦', tone: 'badge' };
}
function clubAchievementIcon(icon, title) {
  const value = String(icon || '');
  if (value && !/[?\uFFFD]/.test(value)) return value;
  const name = String(title || '').toLowerCase();
  if (name.includes('заказ')) return '▣';
  if (name.includes('рефер')) return '♧';
  return '✦';
}


function clubCrestSvg(tone) {
  const crest = {
    member: '<path d="M52 8 88 44 52 86 16 44Z"/><path d="M52 25 71 44 52 68 33 44Z"/><circle cx="52" cy="44" r="5"/>',
    active: '<path d="m52 7 10 25 27 3-21 18 7 27-23-15-23 15 7-27-21-18 27-3Z"/><circle cx="52" cy="48" r="37"/>',
    premium: '<path d="m13 65 8-35 21 20 10-36 10 36 21-20 8 35Z"/><path d="M18 70h68l-8 12H26Z"/><path d="m52 8 7 11-7 11-7-11Z"/>',
    vip: '<path d="m10 66 10-42 22 27 10-39 10 39 22-27 10 42Z"/><path d="M16 71h72l-9 12H25Z"/><path d="m20 25 8-10 8 10-8 8Z M68 25l8-10 8 10-8 8Z M52 5l7 12-7 12-7-12Z"/>',
    legend: '<path d="m7 67 10-47 20 29 15-43 15 43 20-29 10 47Z"/><path d="M13 72h78l-9 12H22Z"/><path d="m52 3 8 13-8 13-8-13Z M16 20l8-12 8 12-8 11Z M80 20l8-12 8 12-8 11Z"/><path d="M28 48h48" opacity=".65"/>',
    ambassador: '<path d="m6 68 10-47 19 28 17-44 17 44 19-28 10 47Z"/><path d="M13 73h78l-9 12H22Z"/><path d="m52 4 12 18-12 15-12-15Z"/><path d="m15 23 9-14 9 14-9 11Z M71 23l9-14 9 14-9 11Z"/><path d="M25 48 12 59 M79 48l13 11 M52 42v27"/>'
  }[tone] || '<path d="M52 8 88 44 52 86 16 44Z"/><path d="M52 25 71 44 52 68 33 44Z"/>';
  return '<svg class="dss-crest dss-crest-' + tone + '" viewBox="0 0 104 96" aria-hidden="true"><defs><linearGradient id="crest-' + tone + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".42" stop-color="currentColor"/><stop offset="1" stop-color="currentColor"/></linearGradient><filter id="crest-glow-' + tone + '" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="2.8" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><path d="M52 3 96 43 83 82 52 93 21 82 8 43Z" fill="#090812" fill-opacity=".36" stroke="url(#crest-' + tone + ')" stroke-width="1.4" opacity=".9"/><path d="M52 10 87 44 76 75 52 85 28 75 17 44Z" fill="none" stroke="currentColor" stroke-opacity=".3" stroke-width="1"/><g fill="none" stroke="url(#crest-' + tone + ')" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" filter="url(#crest-glow-' + tone + ')">' + crest + '</g><circle cx="52" cy="48" r="45" fill="none" stroke="currentColor" opacity=".13"/><path d="M18 88h68" stroke="currentColor" opacity=".2"/></svg>';
}
function renderClubMembershipCard(c, selectedTitle) {
  const meta = clubLevelMeta(c.level_title);
  const equippedCard = ((state.clubActivities && state.clubActivities.cosmetics) || []).find(x => x.kind === "card" && x.equipped);
  const fontMap = {orbitron:"'Orbitron',sans-serif",rajdhani:"'Rajdhani',sans-serif",exo2:"'Exo 2',sans-serif",montserrat:"'Montserrat',sans-serif",georgia:"Georgia,serif",mono:"'Courier New',monospace"};
  const safeColor = (value, fallback) => value === 'rainbow' ? fallback : (value || fallback);
  const cardStyle = equippedCard ? "--club-accent:" + safeColor(equippedCard.card_accent, "#c49aff") + ";--club-glow:" + safeColor(equippedCard.card_accent, "#c49aff") + "66;--club-primary:" + safeColor(equippedCard.card_primary, "#26133b") + ";--club-secondary:" + safeColor(equippedCard.card_secondary, "#0b0812") + ";--club-ornament:" + safeColor(equippedCard.card_ornament, "#ffffff") + ";--club-text:" + safeColor(equippedCard.card_text, "#f8f5ff") + ";--club-font:" + (fontMap[equippedCard.card_font] || fontMap.orbitron) + ";" : "";
  const rainbowClasses = equippedCard ? ["card_primary","card_secondary","card_accent","card_ornament","card_text"].filter(field => equippedCard[field] === "rainbow").map(field => "dss-rainbow-" + field.replace("card_", "")).join(" ") : "";
  const cardAnimation = equippedCard ? " dss-custom-" + (equippedCard.card_animation || "pulse") : "";
  const crest = equippedCard ? '<div class="dss-card-custom-crest" aria-hidden="true">' + esc(equippedCard.icon || '✦') + '</div>' : clubCrestSvg(meta.tone);
  const progress = Math.max(0, Math.min(100, Number(c.progress_percent || 0)));
  const title = selectedTitle ? selectedTitle.title : 'Без титула';
  return '<section class="dss-membership-card dss-card-' + meta.tone + cardAnimation + ' ' + rainbowClasses + ' club-card-enter" style="' + cardStyle + '">' +
    '<div class="dss-card-glow"></div><div class="dss-card-orbit dss-card-orbit-a"></div><div class="dss-card-orbit dss-card-orbit-b"></div>' +
    '<svg class="dss-card-ornament" viewBox="0 0 360 230" preserveAspectRatio="none" aria-hidden="true"><path d="M-20 180 Q75 100 135 145 T270 75 T390 8"/><path d="M-20 205 Q80 120 145 165 T280 95 T390 30"/><path d="M210 -20 Q180 55 250 90 T330 190"/></svg>' +
    '<div class="dss-card-top"><span>DSS CLUB</span><span class="dss-card-edition">MEMBERSHIP · EST. DSS</span></div>' +
    '<div class="dss-card-main"><div class="dss-card-copy"><div class="dss-card-kicker">YOUR STATUS · ' + esc(meta.label) + '</div><div class="dss-card-level">' + esc(c.level_title || 'MEMBER') + '</div><div class="dss-card-title">✦ ' + esc(title) + '</div></div><div class="dss-card-crest-wrap">' + crest + '</div></div>' +
    '<div class="dss-card-balance-row"><div><div class="dss-card-label">AVAILABLE BALANCE</div><div class="dss-card-balance">' + esc(c.balance || 0) + '<small> DCP</small></div></div><div class="dss-card-status"><span class="dss-status-dot"></span>' + (c.next_level ? 'IN PROGRESS' : 'MAX STATUS') + '</div></div>' +
    '<div class="dss-card-progress"><div style="width:' + progress + '%"></div></div><div class="dss-card-footer"><span>LEVEL PROGRESS</span><b>' + progress + '%</b><span class="dss-card-next">' + esc(c.next_level ? 'NEXT · ' + c.next_level : 'TOP MEMBER') + '</span></div>' +
    '</section>';
}

function updateExclusiveCardPreview(form) {
  if (!form || form.id !== 'exclusive-card-form') return;
  const preview = form.querySelector('#exclusive-card-preview');
  if (!preview) return;
  const value = name => String((form.elements[name] && form.elements[name].value) || '');
  const title = value('title').trim() || 'FOUNDER EDITION';
  const description = value('description').trim() || 'Твоя эксклюзивная карточка';
  const icon = value('icon') || '✦';
  const fields = ['primary','secondary','accent','ornament','text'];
  const colors = {};
  fields.forEach(field => {
    const name = 'card_' + field;
    const rainbow = value(name + '_mode') === 'rainbow';
    colors[field] = rainbow ? ({primary:'#26133b',secondary:'#0b0812',accent:'#c49aff',ornament:'#ffffff',text:'#f8f5ff'}[field]) : (value(name) || '#ffffff');
  });
  preview.className = 'dss-membership-card dss-card-ambassador club-card-enter dss-custom-' + (value('card_animation') || 'pulse') +
    fields.filter(field => value('card_' + field + '_mode') === 'rainbow').map(field => ' dss-rainbow-' + field).join('');
  preview.style.cssText = '--club-primary:' + colors.primary + ';--club-secondary:' + colors.secondary +
    ';--club-accent:' + colors.accent + ';--club-glow:' + colors.accent + '66;--club-ornament:' + colors.ornament +
    ';--club-text:' + colors.text + ';--club-font:' + ({orbitron:"'Orbitron',sans-serif",rajdhani:"'Rajdhani',sans-serif",exo2:"'Exo 2',sans-serif",montserrat:"'Montserrat',sans-serif",georgia:'Georgia,serif',mono:"'Courier New',monospace"}[value('card_font')] || "'Orbitron',sans-serif") + ';';
  preview.querySelector('[data-preview-title]').textContent = title;
  preview.querySelector('[data-preview-icon]').textContent = icon;
  preview.querySelector('[data-preview-description]').textContent = description;
  preview.querySelector('.dss-card-ornament').style.stroke = colors.ornament;
  preview.querySelector('.dss-card-level').style.color = colors.text;
  preview.querySelector('.dss-card-title').style.color = colors.text;
}


function renderMirrors() {
  const data = state.mirrorData || { mirrors: [] };
  const mirrors = data.mirrors || [];
  const statusLabels = { pending: 'Ожидает активации', active: 'Активно', disabled: 'Отключено', banned: 'Заблокировано', error: 'Ошибка подключения' };
  return '<div class="section-head"><div><h1 class="section-title">DSS MIRRORS</h1><div class="section-sub">Твои отдельные Telegram-магазины на общей инфраструктуре DSS</div></div><button class="mini-link" data-action="go" data-page="profile">Назад</button></div>' +
    '<div class="card"><div class="row"><b>Твой ранг DSS CLUB</b><span class="status approved">' + esc(data.user_rank || 'MEMBER') + '</span></div><div class="item-sub" style="margin-top:8px">Минимальный ранг: ' + esc(data.minimum_rank || 'PREMIUM') + ' · Награда за подключение: ' + Number(data.creation_reward || 0).toLocaleString('ru-RU') + ' DCP · За завершённый заказ другого покупателя: ' + Number(data.order_reward || 0).toLocaleString('ru-RU') + ' DCP</div></div>' +
    (mirrors.length ? '<div class="card"><b>Лимит зеркал достигнут</b><p class="item-sub">На одного пользователя разрешено только одно зеркало. Уже подключённое зеркало остаётся закреплено за твоим аккаунтом, даже если оно отключено или заблокировано.</p></div>' : (data.enabled && data.eligible ? '<form id="mirror-create-form" class="card"><b>Подключить зеркало</b><p class="item-sub">На один аккаунт DSS можно подключить только одно зеркало. Создай отдельного бота через @BotFather и вставь сюда его HTTP API token. Токен будет отправлен серверу для проверки через Telegram и сохранён только в зашифрованном виде. Не передавай его другим людям.</p><label class="field-label">Токен Telegram-бота</label><input class="field" name="token" type="password" autocomplete="off" minlength="30" maxlength="256" placeholder="123456:ABC..." required><button class="primary full-button" type="submit" style="margin-top:12px">Проверить и добавить бота</button></form>' :
    '<div class="card"><b>' + (data.enabled ? 'Пока недоступно' : 'Создание зеркал приостановлено') + '</b><p class="item-sub">' + (data.enabled ? 'Для создания зеркала нужен ранг ' + esc(data.minimum_rank || 'PREMIUM') + ' или выше.' : 'Администратор временно отключил создание новых зеркал.') + '</p></div>')) +
    '<div class="section-head"><div><h2 class="section-title">Мои зеркала</h2><div class="section-sub">' + mirrors.length + ' подключено</div></div></div>' +
    (mirrors.length ? mirrors.map(m => '<article class="list-card"><div class="row"><b>@' + esc(m.username) + '</b><span class="status ' + (m.status === 'active' ? 'approved' : m.status === 'banned' ? 'rejected' : 'pending') + '">' + esc(statusLabels[m.status] || m.status) + '</span></div><div class="item-sub">ID зеркала: ' + Number(m.id) + ' · Добавлено: ' + dateText(m.created_at) + '</div>' + (m.status === 'pending' ? '<div class="item-sub" style="margin-top:8px">Бот проверен и сохранён. Ожидается активация webhook.</div>' : m.status === 'error' ? '<div class="item-sub" style="margin-top:8px">Не удалось подключить webhook. Попробуй повторить подключение.</div>' : '') + (m.stats ? '<div class="summary-line"><span>Заказов / завершено</span><b>' + Number(m.stats.orders || 0) + ' / ' + Number(m.stats.completed || 0) + '</b></div><div class="summary-line"><span>Покупателей</span><b>' + Number(m.stats.customers || 0) + '</b></div><div class="summary-line"><span>Оборот завершённых заказов</span><b>' + Number(m.stats.revenue || 0).toLocaleString('ru-RU') + ' ₽</b></div><div class="summary-line"><span>Заработано владельцем</span><b>' + Number(m.stats.dcp_earned || 0).toLocaleString('ru-RU') + ' DCP</b></div>' : '') + (m.status === 'active' ? '<a class="mini-link" href="https://t.me/' + encodeURIComponent(m.username) + '" target="_blank" rel="noopener">Открыть бота и нажать Start ↗</a><button class="secondary full-button" style="margin-top:10px" data-action="mirror-owner-status" data-id="' + m.id + '" data-status="disabled">Отключить зеркало</button>' : (m.status === 'disabled' || m.status === 'error') ? '<button class="secondary full-button" style="margin-top:10px" data-action="mirror-owner-status" data-id="' + m.id + '" data-status="pending">Повторить подключение</button>' : '') + '</article>').join('') : '<div class="empty">У тебя пока нет зеркал.</div>');
}
function renderClub() {
  const c = state.club || {}, tx = c.transactions || [], activity = state.clubActivities || {};
  const nextText = c.next_level
    ? ('До ' + c.next_level + ': ' + Math.max(0, Number(c.next_level_orders || 0) - Number(c.completed_orders || 0)) + ' заказов · ' +
       Math.max(0, Number(c.next_level_points || 0) - Number(c.lifetime_earned || 0)) + ' Lifetime DCP' +
       (Number(c.next_level_referrals || 0) ? ' · ' + Math.max(0, Number(c.next_level_referrals) - Number(c.completed_referrals || 0)) + ' рефералов' : ''))
    : 'Достигнут максимальный уровень';
  const ledger = tx.length ? tx.map(t => '<div class="summary-line"><span><b>' + esc(t.reason) + '</b><div class="item-sub">' + dateText(t.created_at) + ' · Баланс: ' + esc(t.balance_after) + ' DCP</div></span><b class="discount">' + (Number(t.amount) >= 0 ? '+' : '') + esc(t.amount) + ' DCP</b></div>').join('') : '<div class="empty">Пока нет операций. DCP начисляются за завершённые заказы.</div>';
  const tasks = (activity.tasks || []).map(t => !t.unlocked
    ? '<article class="list-card club-task-locked"><div class="row"><b>🔒 ' + esc(t.title) + '</b><span class="item-sub">ЗАКРЫТО</span></div><div class="item-sub">' + esc(t.description) + '</div><div class="item-sub" style="margin-top:8px">Откроется на ранге: <b>' + esc(t.required_level || 'следующий ранг') + '</b></div></article>'
    : '<article class="list-card"><div class="row"><b>' + esc(t.title) + '</b><span class="discount">+' + esc(t.reward) + ' DCP</span></div><div class="item-sub">' + esc(t.description) + ' · ' + (t.period === 'daily' ? 'Ежедневно' : 'Еженедельно') + '</div><div class="item-sub" style="margin-top:8px">' + (t.completed ? '✓ Выполнено' : 'Прогресс: ' + esc(t.progress) + '/' + esc(t.target)) + '</div><div style="height:6px;background:#292431;border-radius:20px;overflow:hidden;margin-top:7px"><div style="height:100%;width:' + Math.min(100, Number(t.progress || 0) / Math.max(1, Number(t.target || 1)) * 100) + '%;background:#a78bfa"></div></div></article>').join('') || '<div class="empty">Активных заданий пока нет.</div>';
  const achievements = (activity.achievements || []).map(x => '<article class="club-achievement ' + (x.unlocked ? 'is-unlocked' : 'is-locked') + '"><div class="club-achievement-mark">' + esc(clubAchievementIcon(x.icon, x.title)) + '</div><div class="club-achievement-copy"><div class="row"><b>' + esc(x.title) + '</b><span class="club-achievement-state">' + (x.unlocked ? 'ОТКРЫТО' : 'ЗАКРЫТО') + '</span></div><div class="item-sub">' + esc(x.description) + '</div><div class="item-sub" style="margin-top:6px">' + (Number(x.reward || 0) ? 'Награда: +' + esc(x.reward) + ' DCP' : 'Косметическое достижение') + '</div>' + (x.unlocked && x.reward_type === 'title' ? '<button class="small-button" data-action="equip-club-title" data-key="' + esc(x.key) + '" style="margin-top:8px">' + (activity.selected_title === x.key ? '✓ Установлен' : 'Установить титул') + '</button>' : '') + '</div></article>').join('');
  const cosmetics = activity.cosmetics || [];
  const selectedTitle = (activity.achievements || []).find(x => x.key === activity.selected_title) || cosmetics.find(x => x.key === activity.selected_title);
  const perks = (c.level_perks || []).map(p => '<div class="club-perk"><span>✦</span>' + esc(p) + '</div>').join('');
  const levels = (c.levels || []).map((level, index) => { const meta = clubLevelMeta(level.title); return '<article class="club-level club-level-' + meta.tone + ' ' + (level.unlocked ? 'is-unlocked' : 'is-locked') + '"><div class="club-level-top"><span class="club-level-emblem">' + meta.icon + '</span><span class="club-level-state">' + (level.unlocked ? 'ОТКРЫТ' : 'ЗАКРЫТ') + '</span></div><b class="club-level-title">' + esc(level.title) + '</b><div class="club-level-tag">' + meta.label + '</div><div class="club-level-requirements"><span>▣ ' + esc(level.orders) + ' заказов</span><span>◈ ' + esc(level.points) + ' Lifetime DCP</span>' + (Number(level.referrals || 0) ? '<span>♧ ' + esc(level.referrals) + ' рефералов</span>' : '') + '</div><div class="club-level-monthly">✦ Ежемесячно −' + money(level.monthly_discount || 50) + ' от ' + money(level.monthly_min_order || 300) + '</div></article>'; }).join('');
  const cosmeticInventory = cosmetics.map(x => '<article class="list-card"><div class="row"><b>' + esc(x.icon || '✦') + ' ' + esc(x.title) + '</b><span class="item-sub">' + esc(({avatar:'АВАТАРКА',frame:'РАМКА',badge:'ЗНАЧОК',effect:'ЭФФЕКТ',card:'КАРТОЧКА',title:'ТИТУЛ'}[x.kind] || x.kind)) + ' · ' + esc(x.rarity) + (x.equipped ? ' · НАДЕТО' : '') + '</span></div>' + (x.kind === 'avatar' ? '<div class="club-avatar-preview-wrap">' + (x.image_url ? '<img class="club-avatar-preview" src="' + esc(x.image_url) + '" alt="' + esc(x.title) + '" loading="lazy">' : '<div class="club-avatar-glyph-preview">' + esc(x.icon || '✦') + '</div>') + '</div>' : '') + (x.kind === 'frame' ? '<div class="club-frame-preview" style="--avatar-frame-accent:' + esc(x.card_accent || '#c49aff') + ';--avatar-frame-secondary:' + esc(x.card_primary || '#241333') + '"><span>' + esc(x.icon || '✦') + '</span><small>ПРЕДПРОСМОТР РАМКИ</small></div>' : '') + (x.kind === 'card' ? '<div class="exclusive-mini-preview" style="--club-primary:' + esc(x.card_primary) + ';--club-secondary:' + esc(x.card_secondary) + ';--club-accent:' + esc(x.card_accent) + '"><b>DSS CLUB</b><strong>' + esc(x.title) + '</strong><span>' + esc(x.description || 'Эксклюзивная карточка') + '</span></div>' : '') + '<div class="item-sub">' + esc(x.description || 'Клубная косметика') + '</div>' + (x.requirement_level && x.requirement_level !== 'MEMBER' ? '<div class="item-sub">Выдаётся с ранга: ' + esc(x.requirement_level) + '</div>' : '') + (x.kind === 'card' && x.requirement_type !== 'none' ? '<div class="item-sub">Условие: ' + esc(({orders:'Завершить заказов: ',lifetime_dcp:'Заработать DCP: ',referrals:'Привести купивших рефералов: '}[x.requirement_type] || '')) + esc(x.requirement_value) + '</div>' : '') + '<div class="row" style="margin-top:8px"><button class="small-button" data-action="equip-club-cosmetic" data-key="' + esc(x.key) + '">' + (x.equipped ? '✓ Надето' : 'Надеть') + '</button>' + (x.equipped ? '<button class="secondary small-button" data-action="unequip-club-cosmetic" data-kind="' + esc(x.kind) + '">Снять</button>' : '') + '</div></article>').join('');
  const membershipCard = renderClubMembershipCard(c, selectedTitle);
  const monthly = c.monthly_coupon || null;
  const monthlyPanel = '<section class="club-monthly-perk"><div class="row"><div><div class="eyebrow">MONTHLY MEMBER BENEFIT</div><b>Ежемесячная скидка ' + money(c.monthly_discount || 50) + '</b></div><span class="club-monthly-gem">✦</span></div><div class="item-sub">Минимальная корзина — ' + money(c.monthly_min_order || 300) + '. Действует на все категории, кроме «Наборы». Один раз в месяц, без других промокодов.</div>' + (monthly ? '<div class="club-monthly-code"><span>' + esc(monthly.code) + '</span><b>' + (monthly.used ? 'ИСПОЛЬЗОВАН' : 'АКТИВЕН') + '</b></div><div class="item-sub">' + (monthly.used ? 'В этом месяце скидка уже использована.' : 'Действует до ' + esc(monthly.expires_at || 'конца месяца') + ' · Скидка ' + money(monthly.discount) + ' от ' + money(monthly.min_order)) + '</div>' + (!monthly.used ? '<button class="secondary" data-action="use-promo" data-code="' + esc(monthly.code) + '" style="margin-top:10px">Применить клубный промокод</button>' : '') : '<div class="item-sub">Клубный промокод будет выпущен автоматически.</div>') + '</section>';
  return '<div class="section-head"><div><h1 class="section-title">DSS CLUB</h1><div class="section-sub">Твой клубный статус и прогресс</div></div><button class="mini-link" data-action="go" data-page="profile">Назад</button></div>' +
    membershipCard + monthlyPanel +
    '<div class="club-title-card"><div class="club-title-art"><span>' + clubLevelMeta(c.level_title).icon + '</span><small>PERSONAL INSIGNIA</small></div><div class="club-title-info"><div class="item-sub">ТЕКУЩИЙ ТИТУЛ</div><b>' + esc(selectedTitle ? selectedTitle.title : 'Без титула') + '</b><div class="club-perk-heading">ПРИВИЛЕГИИ ' + esc(c.level_title || 'MEMBER') + '</div>' + (perks || '<div class="item-sub">Базовый доступ к клубу</div>') + '</div></div>' +
    '<div class="section-head"><div><h2 class="section-title">Уровни клуба</h2><div class="section-sub">Для перехода нужны все условия уровня</div></div></div><div class="club-level-list">' + levels + '</div>' +
    '<div class="section-head"><div><h2 class="section-title">Задания</h2><div class="section-sub">Ежедневные и еженедельные активности</div></div></div>' + tasks +
    '<div class="section-head"><div><h2 class="section-title">Достижения</h2><div class="section-sub">Клубные значки и титулы</div></div></div>' + (achievements || '<div class="empty">Достижения скоро появятся.</div>') +
    '<div class="section-head"><div><h2 class="section-title">Моя коллекция</h2><div class="section-sub">Аватарки, рамки, титулы, значки и эффекты</div></div></div>' + (cosmeticInventory || '<div class="empty">Пока нет косметических предметов.</div>') +
    '<div class="section-head"><div><h2 class="section-title">История DCP</h2><div class="section-sub">Последние начисления клуба</div></div></div><div class="card">' + ledger + '</div><div class="item-sub" style="text-align:center;margin:12px 0">DCP — внутренняя бонусная валюта клуба. Не является денежным балансом и не выводится.</div>';
}

function renderPublicDss(data){const c=data.cosmetics||{},badge=c.badge,frame=c.frame;return '<div class="dss-id-card"><div class="eyebrow">DEAD SMOKE STORE · VERIFIED MEMBER</div><div class="dss-id-code">'+esc(data.public_code)+'</div><h1>'+esc(data.display_name)+'</h1><div class="dss-public-rank">'+esc(data.level)+'</div><div class="metric-grid"><div class="metric"><div class="metric-value">'+Number(data.orders_count||0)+'</div><div class="metric-label">Завершённых заказов</div></div><div class="metric"><div class="metric-value">'+(data.achievements||[]).length+'</div><div class="metric-label">Витринных достижений</div></div></div></div><h2 class="section-title">DSS SHOWCASE</h2>'+(data.achievements||[]).map(x=>'<article class="club-achievement is-unlocked"><div class="club-achievement-mark">'+esc(x.icon||'✦')+'</div><div class="club-achievement-copy"><b>'+esc(x.title)+'</b><div class="item-sub">'+esc(x.description||'')+'</div></div></article>').join('')+'<div class="item-sub">Публичный профиль DSS. Данные опубликованы владельцем.</div>';}
function renderAchievements(){const a=(state.clubActivities&&state.clubActivities.achievements)||[],u=a.filter(x=>x.unlocked),l=a.filter(x=>!x.unlocked),card=x=>'<article class="club-achievement '+(x.unlocked?'is-unlocked':'is-locked')+'"><div class="club-achievement-mark">'+esc(x.icon||'✦')+'</div><div class="club-achievement-copy"><b>'+esc(x.title)+'</b><div class="item-sub">'+esc(x.description||'')+'</div><div class="item-sub">'+(x.unlocked?'ПОЛУЧЕНО':'ЗАКРЫТО')+'</div></div></article>';return '<div class="section-head"><div><h1 class="section-title">Витрина достижений</h1><div class="section-sub">Твои трофеи DSS CLUB</div></div><button class="mini-link" data-action="go" data-page="profile">← Назад</button></div><div class="metric-grid"><div class="metric"><div class="metric-value">'+u.length+'</div><div class="metric-label">Получено</div></div><div class="metric"><div class="metric-value">'+a.length+'</div><div class="metric-label">Всего</div></div></div><h2 class="section-title">Полученные</h2>'+(u.length?u.map(card).join(''):'<div class="empty">Пока нет достижений.</div>')+'<h2 class="section-title">Коллекция</h2>'+l.map(card).join('')+'<button class="primary full-button" data-action="go" data-page="showcase">Собрать DSS SHOWCASE →</button>';}
function renderPublicDssProfile(){
  const p=state.publicDssProfile;
  if(!p)return '';
  const achievements=p.achievements||[];
  const meta=clubLevelMeta(p.level);
  const cosmetics=p.cosmetics||{};
  const avatar=cosmetics.avatar;
  const frame=cosmetics.frame;
  const rainbowFrame=!!(frame&&String(frame.card_accent||'').toLowerCase()==='rainbow');
  const frameStyle=frame&&!rainbowFrame?'--avatar-frame-accent:'+esc(frame.card_accent||'#c49aff')+';--avatar-frame-secondary:'+esc(frame.card_primary||'#241333')+';':'';
  const frameClass=frame?' has-avatar-frame avatar-frame-'+(rainbowFrame?'rainbow':esc(frame.card_animation||'pulse')):'';
  const avatarHtml=avatar&&avatar.image_url?'<img src="'+esc(avatar.image_url)+'" alt="" class="profile-avatar-image">':'<span class="profile-avatar-glyph">'+esc(avatar?avatar.icon||'✦':'◉')+'</span>';
  const displayName=p.username?'@'+String(p.username).replace(/^@/,''):(p.display_name||'DSS Member');
  return '<section class="dss-id-card dss-id-'+meta.tone+' dss-id-public"><div class="dss-id-card-glow"></div>'+
    '<div class="dss-id-top"><span>DEAD SMOKE STORE</span><span>PUBLIC MEMBER</span></div>'+
    '<div class="dss-id-main"><div class="profile-avatar dss-id-avatar'+frameClass+'" style="'+frameStyle+'">'+avatarHtml+'</div>'+
    '<div class="dss-id-person"><div class="dss-id-person-name">'+esc(displayName)+'</div><div class="dss-id-person-caption">УЧАСТНИК DSS CLUB</div>'+
    '<div class="dss-id-rank"><span>'+clubCrestSvg(meta.tone)+'</span><b>'+esc(p.level||'MEMBER')+'</b></div></div></div>'+
    '<div class="dss-id-balance"><span>КЛУБНЫЙ БАЛАНС</span><strong>'+Number(p.dcp_balance||0).toLocaleString('ru-RU')+' <small>DCP</small></strong></div>'+
    '<div class="dss-id-stats"><div><strong>'+Number(p.orders_count||0)+'</strong><span>ЗАКАЗОВ</span></div><div><strong>'+money(p.total_spent||0)+'</strong><span>ПОКУПКИ</span></div><div><strong>'+dateText(p.identity_created_at)+'</strong><span>DSS ID С</span></div></div>'+
    '<div class="dss-id-code-row"><span>УНИКАЛЬНЫЙ КОД</span><b>'+esc(p.public_code)+'</b></div></section>'+
    '<section class="dss-id-showcase"><div class="section-head"><div><h3 class="section-title">DSS SHOWCASE</h3><div class="section-sub">Достижения участника</div></div><span class="dss-id-showcase-count">'+achievements.length+'</span></div>'+
    (achievements.length?achievements.map(x=>'<div class="dss-id-achievement"><span>'+esc(x.icon||'✦')+'</span><b>'+esc(x.title||'Достижение')+'</b></div>').join(''):'<p class="item-sub">Участник пока не добавил достижения в витрину.</p>')+'</section>';
}
function renderDssId(){
  const d=state.dssIdentity||{};
  const p=state.profile||{};
  const club=state.club||{};
  const meta=clubLevelMeta(club.level_title||club.level);
  const cosmetics=(state.clubActivities&&state.clubActivities.cosmetics)||[];
  const avatarCosmetic=cosmetics.find(x=>x.kind==='avatar'&&x.equipped);
  const frame=cosmetics.find(x=>x.kind==='frame'&&x.equipped);
  const rainbowFrame=!!(frame&&String(frame.card_accent||'').toLowerCase()==='rainbow');
  const frameStyle=frame&&!rainbowFrame?'--avatar-frame-accent:'+esc(frame.card_accent||'#c49aff')+';--avatar-frame-secondary:'+esc(frame.card_primary||'#241333')+';':'';
  const frameClass=frame?' has-avatar-frame avatar-frame-'+(rainbowFrame?'rainbow':esc(frame.card_animation||'pulse')):'';
  const avatarUrl=avatarCosmetic&&avatarCosmetic.image_url?avatarCosmetic.image_url:p.photo_url;
  const avatarHtml=avatarCosmetic?(avatarCosmetic.image_url?'<img src="'+esc(avatarCosmetic.image_url)+'" alt="" class="profile-avatar-image">':'<span class="profile-avatar-glyph">'+esc(avatarCosmetic.icon||'✦')+'</span>'):(avatarUrl?'<img src="'+esc(avatarUrl)+'" alt="" class="profile-avatar-image">':'<span class="profile-avatar-glyph">◉</span>');
  const normalName=[p.first_name,p.last_name].filter(Boolean).join(' ').trim()||p.username||'Участник DSS';
  const shownName=d.public_enabled&&p.telegram_username?'@'+String(p.telegram_username).replace(/^@/,''):normalName;
  return '<div class="section-head"><div><h1 class="section-title">DSS ID 2.0</h1><div class="section-sub">Твоя клубная карта участника</div></div></div>'+
    '<section class="dss-id-card dss-id-'+meta.tone+'"><div class="dss-id-card-glow"></div>'+
    '<div class="dss-id-top"><span>DEAD SMOKE STORE</span><span>MEMBERSHIP · EST. DSS</span></div>'+
    '<div class="dss-id-main"><div class="profile-avatar dss-id-avatar'+frameClass+'" style="'+frameStyle+'">'+avatarHtml+'</div>'+
    '<div class="dss-id-person"><div class="dss-id-person-name">'+esc(shownName)+'</div><div class="dss-id-person-caption">'+(d.public_enabled?'ПУБЛИЧНЫЙ ПРОФИЛЬ':'ЛИЧНЫЙ ПРОФИЛЬ')+'</div>'+
    '<div class="dss-id-rank"><span>'+clubCrestSvg(meta.tone)+'</span><b>'+esc(club.level_title||'MEMBER')+'</b></div></div></div>'+
    '<div class="dss-id-balance"><span>ТВОЙ БАЛАНС</span><strong>'+Number(club.balance||0).toLocaleString('ru-RU')+' <small>DCP</small></strong></div>'+
    '<div class="dss-id-stats"><div><strong>'+Number(p.orders_count||0)+'</strong><span>ЗАКАЗОВ</span></div><div><strong>'+money(p.balance||0)+'</strong><span>ПОКУПКИ</span></div><div><strong>'+dateText(d.created_at)+'</strong><span>DSS ID С</span></div></div>'+
    '<div class="dss-id-code-row"><span>ТВОЙ УНИКАЛЬНЫЙ КОД</span><b>'+esc(d.public_code||'')+'</b></div></section>'+
    '<div class="card dss-id-controls"><div class="row"><div><b>Видимость профиля</b><div class="item-sub">'+(d.public_enabled?'Участники могут найти твою карту по полному коду.':'Профиль закрыт и не отображается в поиске.')+'</div></div><span class="dss-id-visibility '+(d.public_enabled?'is-public':'')+'">'+(d.public_enabled?'ОТКРЫТ':'ЗАКРЫТ')+'</span></div>'+
    '<button class="'+(d.public_enabled?'danger':'primary')+' full-button" data-action="toggle-public-id">'+(d.public_enabled?'Закрыть профиль':'Опубликовать DSS ID')+'</button>'+
    '<button class="secondary full-button" data-action="go" data-page="showcase">Настроить SHOWCASE</button>'+
    '<button class="secondary full-button" data-action="go" data-page="profile">Назад в профиль</button></div>'+
    '<div class="section-head"><div><h2 class="section-title">Найти участника</h2><div class="section-sub">По полному коду DSS ID</div></div></div>'+
    '<form id="dss-id-search-form" class="card"><label class="field-label">Код участника</label><input class="field" name="public_code" type="text" maxlength="12" minlength="12" placeholder="DSS-XXXXXXXX" autocomplete="off" autocapitalize="characters" required><button class="primary full-button" type="submit">Найти участника</button></form>'+
    renderPublicDssProfile();
}
function renderShowcase(){const d=state.dssIdentity||{},a=(state.clubActivities&&state.clubActivities.achievements)||[],sel=new Set(d.showcase_keys||[]),u=a.filter(x=>x.unlocked);return '<div class="section-head"><div><h1 class="section-title">DSS SHOWCASE</h1><div class="section-sub">Персональная коллекция достижений</div></div><button class="mini-link" data-action="go" data-page="profile">← Назад</button></div><div class="card"><p class="item-sub">Выбери до 12 достижений для публичной витрины. Они будут видны только при включённом DSS ID.</p>'+(u.length?u.map(x=>'<label class="showcase-option"><input type="checkbox" data-showcase-key="'+esc(x.key)+'" '+(sel.has(x.key)?'checked':'')+'><span>'+esc(x.icon||'✦')+' '+esc(x.title)+'</span></label>').join(''):'<div class="empty">Сначала получи достижение.</div>')+'<button class="primary full-button" data-action="save-showcase">Сохранить витрину</button></div><button class="secondary full-button" data-action="go" data-page="dssid">К DSS ID</button>';}
function renderSupport(){
 const tickets=state.supportTickets||[],active=tickets.find(t=>t.status==='open');
 const form=active?'<div class="card"><div class="eyebrow">ОБРАЩЕНИЕ #'+active.id+'</div><b>'+esc(active.subject)+'</b><p class="item-sub">Тикет открыт. Продолжи диалог в Telegram-чате с ботом — Mini App не поддерживает переписку.</p></div>':'<form id="support-new-form" class="card"><b>Новое обращение</b><label class="field-label">Тема</label><input class="field" name="subject" maxlength="120" placeholder="Например, вопрос по заказу"><label class="field-label">Опиши проблему</label><textarea class="field" name="text" required maxlength="4000" placeholder="Подробно опиши, с чем нужна помощь…"></textarea><button class="primary full-button" type="submit">Отправить обращение</button></form>';
 return '<div class="section-head"><div><h1 class="section-title">DSS SUPPORT</h1><div class="section-sub">Создай обращение — продолжение диалога будет в Telegram-боте</div></div></div>'+form+'<div class="card"><div class="eyebrow">ВАЖНО</div><b>Дальше общение в чате бота</b><p class="item-sub">После отправки заявки бот напишет тебе. Отвечай на его сообщение прямо в Telegram — администратор продолжит диалог там. В Mini App доступен только просмотр статуса обращения.</p></div><div class="section-head"><h2 class="section-title">Мои обращения</h2><button class="mini-link" data-action="reload-support">Обновить</button></div>'+(tickets.length?tickets.map(t=>'<article class="list-card"><div class="row"><b>#'+t.id+' · '+esc(t.subject)+'</b><span class="status '+(t.status==='closed'?'rejected':'approved')+'">'+(t.status==='closed'?'Закрыто':'Открыто')+'</span></div><div class="item-sub">Создано: '+esc((t.created_at||'').slice(0,16).replace('T',' '))+'</div></article>').join(''):'<div class="empty">Обращений пока нет.</div>');
}
function renderAdminSupport(){
 const tickets=state.adminSupportTickets||[];
 return '<div class="card"><b>Обработка обращений — в Telegram</b><p class="item-sub">Открывай уведомление DSS SUPPORT в чате бота. Там можно ответить пользователю и закрыть тикет. Переписка не ведётся в Mini App.</p></div>'+(tickets.length?tickets.map(t=>'<article class="list-card"><div class="row"><b>#'+t.id+' · '+esc(t.subject)+'</b><span class="status '+(t.status==='closed'?'rejected':'approved')+'">'+esc(t.status==='closed'?'Закрыто':'Открыто')+'</span></div><div class="item-sub">Покупатель: '+esc(t.user&&t.user.username?'@'+t.user.username:'ID '+(t.user&&t.user.id))+'</div></article>').join(''):'<div class="empty">Обращений пока нет.</div>');
}
function renderCustomerAnalytics(){const a=state.customerAnalytics;if(!a)return '<div class="empty">Нет данных</div>';return '<select class="field" id="customer-period"><option value="all">Всё время</option><option value="30d">30 дней</option><option value="7d">7 дней</option></select><div class="metric-grid">'+[['Пользователей',a.registered_users],['Покупали',a.active_buyers],['Повторные',a.repeat_buyers],['Доля повторных',a.repeat_rate+'%'],['Заказов',a.orders],['Выручка',money(a.revenue)],['Заказов на клиента',a.avg_orders_per_buyer],['Без покупок',a.no_completed_orders]].map(x=>'<div class="metric"><div class="metric-value">'+x[1]+'</div><div class="metric-label">'+x[0]+'</div></div>').join('')+'</div><h2 class="section-title">Топ покупателей</h2>'+(a.top_buyers||[]).map((x,i)=>'<div class="summary-line"><span>#'+(i+1)+' · ID '+x.user_id+' · '+x.orders+' заказов</span><b>'+money(x.spent)+'</b></div>').join('');}

function renderPromos() {
  if (!state.promos.length) return '<div class="section-head"><div><h1 class="section-title">Мои промокоды</h1><div class="section-sub">Доступные скидки</div></div></div><div class="empty"><div class="empty-emoji">🎟</div>Активных промокодов пока нет.<p>Приглашай друзей и возвращайся после покупок.</p></div>';
  return '<div class="section-head"><div><h1 class="section-title">Мои промокоды</h1><div class="section-sub">Персональные и клубные скидки</div></div></div>' + state.promos.map(p => '<div class="list-card ' + (p.is_club ? 'club-monthly-promo' : '') + '"><div class="row"><div><div class="item-title">' + esc(p.code) + '</div><div class="item-sub">' + (p.is_club ? 'DSS CLUB · Ежемесячная привилегия' : (p.kind === 'percent' ? 'Процентная скидка' : 'Скидка в рублях')) + '</div></div><div class="price discount">' + (p.kind === 'percent' ? '−' + esc(p.amount) + '%' : '−' + money(p.amount)) + '</div></div>' + (p.is_club ? '<div class="item-sub">Корзина от ' + money(p.min_order || 0) + ' · Кроме категории «Наборы» · До ' + esc(p.expires_at || 'конца месяца') + '</div>' : '') + '<div class="row" style="margin-top:12px"><span class="item-sub">Использовано ' + esc(p.used_count) + ' из ' + esc(p.max_uses) + '</span><button class="secondary" data-action="use-promo" data-code="' + esc(p.code) + '">В корзину</button></div></div>').join('');
}
function renderLeaders() {
  const refs = state.leaderKind === 'refs';
  const list = refs ? state.topref : state.top;
  const title = refs ? 'Топ реферов' : 'Топ покупателей';
  if (!list.length) return '<div class="section-head"><div><h1 class="section-title">' + title + '</h1><div class="section-sub">Рейтинг сообщества</div></div></div><div class="tabs"><button class="tab ' + (!refs ? 'active' : '') + '" data-action="leaders" data-kind="buyers">Покупатели</button><button class="tab ' + (refs ? 'active' : '') + '" data-action="leaders" data-kind="refs">Реферы</button></div><div class="empty">Пока нет данных для рейтинга.</div><button class="secondary full-button" data-action="go" data-page="profile">Назад в профиль</button>';
  return '<div class="section-head"><div><h1 class="section-title">' + title + '</h1><div class="section-sub">Топ-10 участников</div></div></div><div class="tabs"><button class="tab ' + (!refs ? 'active' : '') + '" data-action="leaders" data-kind="buyers">Покупатели</button><button class="tab ' + (refs ? 'active' : '') + '" data-action="leaders" data-kind="refs">Реферы</button></div><div class="card">' + list.map((u, i) => { const cosmetics = u.club_cosmetics || {}; const badge = cosmetics.badge; const frame = cosmetics.frame; const avatar = cosmetics.avatar; const effect = cosmetics.effect; const rainbow = !!(frame && String(frame.card_accent || '').toLowerCase() === 'rainbow'); const frameStyle = frame && !rainbow ? '--avatar-frame-accent:' + esc(frame.card_accent || '#c49aff') + ';--avatar-frame-secondary:' + esc(frame.card_primary || '#241333') + ';' : ''; const frameClass = frame ? ' has-avatar-frame avatar-frame-' + (rainbow ? 'rainbow' : esc(frame.card_animation || 'pulse')) : ''; const thumb = avatar && avatar.image_url ? '<img src="' + esc(avatar.image_url) + '" alt="" class="profile-avatar-image">' : '<span class="profile-avatar-glyph">' + esc(avatar ? avatar.icon || '✦' : (badge ? badge.icon || '✦' : '◉')) + '</span>'; const flair = [badge && (badge.icon || '✦'), frame && '▣', effect && '✧'].filter(Boolean).join(' '); return '<div class="item-row leader-item"><span class="leader-rank">#' + (i + 1) + '</span><div class="profile-avatar leader-avatar' + frameClass + '" style="' + frameStyle + '">' + thumb + '</div><div class="item-info"><div class="item-title">' + esc(u.username ? '@' + String(u.username).replace('@', '') : 'Пользователь ' + u.user_id) + '</div><div class="item-sub">ID ' + esc(u.user_id) + (flair ? ' · ' + esc(flair) : '') + '</div></div><b class="discount">' + (refs ? esc(u.value) + ' чел.' : money(u.value)) + '</b></div>'; }).join('') + '</div><button class="secondary full-button" data-action="go" data-page="profile">Назад в профиль</button>';
}
function adminTabs() {
  const tabs = [['orders', 'Заказы'], ['products', 'Товары'], ['users', 'Пользователи'], ['promos', 'Промокоды'], ['reviews', 'Отзывы'], ['club', 'DSS CLUB'], ['stats', 'Статистика'], ['customers','Анализ'], ['support','Поддержка'], ['mirrors','DSS MIRRORS'], ['broadcast', 'Рассылка']];
  return '<div class="tabs">' + tabs.map(t => '<button class="tab ' + (state.adminTab === t[0] ? 'active' : '') + '" data-action="admin-tab" data-tab="' + t[0] + '">' + t[1] + '</button>').join('') + '</div>';
}
function renderAdmin() {
  if (!state.user || !state.user.is_admin) return '<div class="empty">Нет доступа к админ-панели.</div>';
  let body = '';
  if (state.adminTab === 'orders') {
    const list = state.adminOrders || [];
    body = '<div class="row" style="margin:12px 0"><b>Последние заказы</b><button class="mini-link" data-action="reload-admin">Обновить</button></div>' + (list.length ? list.map(o => {
      const st = statusInfo(o.status);
      const next = o.status === 'accepted' ? [['assembling','Начать сборку'],['rejected','Отклонить']] :
        o.status === 'assembling' ? [['assembled','Отметить собранным'],['rejected','Отклонить']] :
        o.status === 'assembled' ? (o.delivery_type === 'cdek' ? [['in_transit','Передать в доставку'],['rejected','Отклонить']] : [['completed','Выдать заказ'],['rejected','Отклонить']]) :
        o.status === 'in_transit' ? [['completed','Завершить заказ']] : [];
      const statusButtons = next.length ? '<div class="row" style="margin-top:12px">' + next.map(x => '<button class="' + (x[0] === 'rejected' ? 'danger' : 'primary') + '" data-action="change-order-status" data-status="' + x[0] + '" data-id="' + o.id + '">' + x[1] + '</button>').join('') + '</div>' : '';
      const history = (o.status_history || []).map(h => '<div class="item-sub">✓ ' + esc(statusInfo(h.status)[1]) + ' · ' + dateText(h.changed_at) + '</div>').join('');
      return '<article class="list-card"><div class="row"><b>' + esc(o.order_number || ('DSS-' + String(o.id).padStart(6, '0'))) + '</b><span class="status ' + st[0] + '">' + st[1] + '</span></div><div class="item-sub" style="margin:6px 0">ID ' + o.user_id + ' · ' + esc(o.username || 'без username') + ' · ' + dateText(o.created_at) + '</div>' +
        (o.items || []).map(i => '<div class="summary-line"><span>' + esc(i.brand) + ' — ' + esc(i.flavor) + ' × ' + Number(i.quantity || 1) + '</span><span>' + money(i.price * Number(i.quantity || 1)) + '</span></div>').join('') +
        '<div class="summary-line"><span>' + (o.delivery_type === 'cdek' ? 'СДЭК · ' + esc(o.delivery_name || '') + ' · ' + esc(o.delivery_phone || '') + ' · ' + esc(o.delivery_address || '') : 'Самовывоз') + '</span><b>' + money(o.total) + '</b></div>' +
        (o.promo_codes ? '<div class="item-sub">Промокоды: ' + esc(o.promo_codes) + '</div>' : '') +
        (history ? '<div class="divider"></div><div class="item-sub">История статусов</div>' + history : '') + statusButtons + '</article>';
    }).join('') : '<div class="empty">Заказов пока нет.</div>');
  } else if (state.adminTab === 'products') {
    body = '<form id="admin-product-form" class="card"><b>Добавить товар</b><label class="field-label">Категория</label><select name="category_id" class="field" required>' + state.categories.map(c => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join('') + '</select><div class="form-row"><div><label class="field-label">Бренд</label><input class="field" name="brand" required maxlength="64"></div><div><label class="field-label">Вкус / вариант</label><input class="field" name="flavor" required maxlength="64"></div></div><label class="field-label">Описание товара</label><textarea class="field admin-product-description" name="description" maxlength="4000" rows="4" placeholder="Расскажи покупателю о товаре, характеристиках и особенностях…"></textarea><div class="item-sub">До 4 000 символов. Описание увидят покупатели в карточке товара.</div><label class="field-label">Цена продажи, ₽</label><input class="field" type="number" min="1" step="0.01" name="price" required><label class="field-label">Закупочная цена за 1 шт., ₽ (только администратор)</label><input class="field" type="number" min="0" step="0.01" name="cost_price" placeholder="Не указана"><label class="field-label">Количество на складе, шт.</label><input class="field" type="number" min="0" max="1000000" step="1" name="stock_qty" value="1" required>' + rankReleaseFields({}, '') + '<label class="field-label">Фотографии товара</label><label class="file-picker">📷 Выбрать фотографии (до 5)<input id="admin-product-images" type="file" name="images" accept="image/jpeg,image/png,image/webp" multiple><span class="file-picker-hint" id="admin-product-images-hint">Нажми, чтобы открыть галерею телефона</span></label><div class="item-sub">JPG, PNG или WEBP · до 5 МБ на фото</div><button class="primary" type="submit" style="margin-top:12px">Добавить товар</button></form>' +
      state.adminProducts.map(p => '<article class="admin-product" data-product="' + p.id + '"><div class="row"><b>Товар №' + p.number + '</b><span class="status ' + (p.in_stock ? 'approved' : 'rejected') + '">' + (p.in_stock ? 'В наличии' : 'Скрыт') + '</span></div><div class="item-sub">Доступно: ' + Number(p.stock_qty || 0) + ' шт. · В резерве: ' + Number(p.reserved_qty || 0) + ' шт.</div><div class="admin-product-grid" style="margin-top:10px"><input class="field" name="brand" value="' + esc(p.brand) + '"><input class="field" name="flavor" value="' + esc(p.flavor) + '"><input class="field" name="price" type="number" min="1" step="0.01" value="' + esc(p.price) + '"><input class="field" name="cost_price" type="number" min="0" step="0.01" value="' + (p.cost_price == null ? "" : esc(p.cost_price)) + '" placeholder="Закупка/шт."><input class="field" name="stock_qty" type="number" min="0" max="1000000" value="' + esc(p.stock_qty || 0) + '" placeholder="Остаток, шт."><select class="field" name="category_id">' + state.categories.map(c => '<option value="' + c.id + '" ' + (c.id === p.category_id ? 'selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></div><label class="field-label">Описание товара</label><textarea class="field admin-product-description" name="description" maxlength="4000" rows="4" placeholder="Описание для покупателей…">' + esc(p.description || '') + '</textarea>' + rankReleaseFields(p.rank_release_dates || {}, p.public_release_at || '') + (p.images || []).map((url, index) => '<div class="row" style="margin-top:8px"><img src="' + esc(url) + '" alt="Фото товара" loading="lazy" decoding="async" style="width:64px;height:64px;object-fit:cover;border-radius:8px"><span class="item-sub">Фото ' + (index + 1) + '</span><button class="danger" data-action="delete-product-image" data-id="' + p.id + '" data-index="' + index + '">Убрать</button></div>').join('') + '<label class="field-label" style="margin-top:8px">Добавить фотографии</label><label class="file-picker">📷 Выбрать фото<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-product-images="' + p.id + '"><span class="file-picker-hint">Можно добавить до 5 фото всего</span></label><div class="row" style="margin-top:9px"><button class="small-button" data-action="save-product" data-id="' + p.id + '">Сохранить</button><button class="small-button" data-action="toggle-product" data-id="' + p.id + '">' + (p.in_stock ? 'Скрыть' : 'Вернуть') + '</button><button class="danger" data-action="delete-product" data-id="' + p.id + '">Удалить</button></div></article>').join('');
  } else if (state.adminTab === 'users') {
    body = '<form id="user-search" class="card"><label class="field-label">Поиск по ID, @username или имени</label><div class="row"><input name="q" class="field" value="' + esc(state.adminQuery) + '" placeholder="@username или ID" style="min-width:0"><button class="secondary" type="submit">Найти</button></div></form>' +
      (state.adminUsers || []).map(u => '<article class="list-card"><div class="row"><b>' + esc(u.username ? '@' + String(u.username).replace('@', '') : 'ID ' + u.id) + '</b><span class="status ' + (u.is_banned ? 'rejected' : 'approved') + '">' + (u.is_banned ? 'Заблокирован' : 'Активен') + '</span></div><div class="item-sub" style="margin:5px 0 10px">ID ' + u.id + ' · Заказов для клуба ' + u.orders_count + ' (корректировка ' + Number(u.orders_adjustment || 0) + ') · Рефералов ' + u.referrals_count + ' (корректировка ' + Number(u.referrals_adjustment || 0) + ') · Потрачено ' + money(u.balance) + '</div><form class="admin-order-adjust-form" data-user-id="' + u.id + '" style="margin:8px 0"><label class="field-label">Изменить число заказов клуба (+/-)</label><div class="row"><input class="field" name="amount" type="number" step="1" required placeholder="+5 или -2" style="min-width:0"><button class="small-button" type="submit">Применить</button></div></form><form class="admin-referral-adjust-form" data-user-id="' + u.id + '" style="margin:8px 0"><label class="field-label">Изменить число клубных рефералов (+/-)</label><div class="row"><input class="field" name="amount" type="number" step="1" required placeholder="+5 или -2" style="min-width:0"><button class="small-button" type="submit">Применить</button></div></form><div class="row">' + (u.is_banned ? '<button class="small-button" data-action="unban-user" data-id="' + u.id + '">Разблокировать</button>' : '<button class="danger" data-action="ban-user" data-id="' + u.id + '">Заблокировать</button>') + '<button class="small-button" data-action="reset-user" data-id="' + u.id + '">Сбросить статистику</button></div></article>').join('');
  } else if (state.adminTab === 'promos') {
    const targetOptions = '<option value="all">Весь каталог</option>' +
      (state.categories || []).map(x => '<option value="category:' + x.id + '">Категория: ' + esc(x.name) + ' (ID ' + x.id + ')</option>').join('') +
      (state.adminProducts || []).map(x => '<option value="product:' + x.id + '">Товар №' + x.number + ' · ' + esc(x.brand) + ' — ' + esc(x.flavor) + '</option>').join('');
    body = '<form id="admin-promo-form" class="card"><b>Создать промокод / акцию</b><label class="field-label">Код (пусто = сгенерировать)</label><input class="field" name="code" maxlength="16" placeholder="DSS2026"><div class="form-row"><div><label class="field-label">Тип скидки</label><select class="field" name="kind"><option value="fixed">Сумма, ₽</option><option value="percent">Процент, %</option></select></div><div><label class="field-label">Размер</label><input class="field" name="amount" type="number" min="0.01" step="0.01" required></div></div><label class="field-label">Где действует</label><select class="field" name="target">' + targetOptions + '</select><label class="field-label">Минимальная сумма корзины, ₽ (0 = без ограничения)</label><input class="field" name="min_order" type="number" min="0" step="0.01" value="0" required><div class="form-row"><div><label class="field-label">Владелец (0 = все)</label><input class="field" name="owner_id" type="number" min="0" value="0" required></div><div><label class="field-label">Лимит активаций</label><input class="field" name="max_uses" type="number" min="1" value="1" required></div></div><div class="form-row"><div><label class="field-label">Начало (МСК, необязательно)</label><input class="field" name="starts_at" type="datetime-local"></div><div><label class="field-label">Окончание (МСК, необязательно)</label><input class="field" name="expires_at" type="datetime-local"></div></div><button class="primary" type="submit" style="margin-top:12px">Создать</button></form>' +
      (state.adminPromos || []).map(p => {
        const target = p.target_type === 'product' ? 'товар ID ' + p.target_id : p.target_type === 'category' ? 'категория ID ' + p.target_id : 'весь каталог';
        const schedule = (p.starts_at ? 'с ' + String(p.starts_at).replace('T', ' ') : '') + (p.expires_at ? ' до ' + String(p.expires_at).replace('T', ' ') : '');
        return '<article class="list-card"><div class="row"><b>' + esc(p.code) + '</b><span class="price">' + (p.kind === 'percent' ? '−' + esc(p.amount) + '%' : '−' + money(p.amount)) + '</span></div><div class="item-sub">' + esc(target) + ' · минимум ' + money(p.min_order || 0) + ' · владелец ' + p.owner_id + '</div><div class="item-sub">Использований ' + p.used_count + '/' + p.max_uses + ' · ' + (p.active ? 'по времени активно' : 'вне срока действия') + (schedule ? ' · ' + esc(schedule) : '') + (p.used ? ' · лимит исчерпан' : '') + '</div><button class="danger" data-action="delete-promo" data-code="' + esc(p.code) + '" style="margin-top:10px">Удалить</button></article>';
      }).join('');
  } else if (state.adminTab === 'reviews') {
    body = (state.adminReviews || []).length ? state.adminReviews.map(r => '<article class="list-card"><div class="row"><b>Заказ №' + esc(r.order_id) + '</b><span class="discount">' + '★'.repeat(Number(r.rating || 0)) + '☆'.repeat(5 - Number(r.rating || 0)) + '</span></div><div class="item-sub" style="margin:6px 0 10px">Пользователь ID ' + esc(r.user_id) + ' · ' + dateText(r.published_at) + '</div><p>' + esc(r.text || 'Без текста') + '</p>' + (r.photo_url ? '<img src="' + esc(r.photo_url) + '" alt="Фото к отзыву" loading="lazy" style="display:block;width:100%;max-height:320px;object-fit:contain;background:#111;border-radius:12px;margin-top:10px">' : '') + '</article>').join('') : '<div class="empty">Отзывов пока нет.</div>';
  } else if (state.adminTab === 'club') {
    const cfg = state.adminClubConfig || {};
    const economy = cfg.economy || {};
    body = '<div class="card"><b>Экономика и правила DSS CLUB</b><p class="item-sub">Изменяй бонусы, курсы DCP, пороги обмена, уровни и достижения. Настройки сохраняются в базе данных.</p><form id="club-config-form"><label class="field-label">Полная конфигурация клуба (JSON)</label><textarea class="field" name="config_json" rows="18" spellcheck="false" style="font-family:monospace;font-size:12px;min-height:300px">' + esc(JSON.stringify(cfg, null, 2)) + '</textarea><button class="primary" type="submit" style="margin-top:10px">Сохранить настройки DSS CLUB</button></form></div>' +
      '<div class="card"><b>Быстрая настройка экономики</b><form id="club-economy-form"><div class="form-row"><div><label class="field-label">DCP за заказ</label><input class="field" name="order_dcp" type="number" min="0" value="' + Number(economy.order_dcp || 0) + '"></div><div><label class="field-label">Бонус за первую покупку</label><input class="field" name="first_order_dcp" type="number" min="0" value="' + Number(economy.first_order_dcp || 0) + '"></div></div><div class="form-row"><div><label class="field-label">DCP за реферала</label><input class="field" name="referral_dcp" type="number" min="0" value="' + Number(economy.referral_dcp || 0) + '"></div><div><label class="field-label">Курс DCP за 1 ₽ скидки</label><input class="field" name="dcp_per_ruble" type="number" min="1" value="' + Number(economy.dcp_per_ruble || 100) + '"></div></div><div class="form-row"><div><label class="field-label">Минимальная корзина для обмена, ₽</label><input class="field" name="min_order" type="number" min="0" value="' + Number(economy.min_order || 0) + '"></div><div><label class="field-label">Минимальная цена товара, ₽</label><input class="field" name="min_product_price" type="number" min="0" value="' + Number(economy.min_product_price || 0) + '"></div></div><label class="field-label">Таблица скидок: сумма корзины:скидка (через запятую)</label><input class="field" name="redemption_tiers" value="' + esc((economy.redemption_tiers || []).map(x => x.join(':')).join(', ')) + '" placeholder="500:100, 1000:150"><label class="field-label">Рубежи заказов: количество:DCP</label><input class="field" name="order_milestones" value="' + esc((economy.order_milestones || []).map(x => x.join(':')).join(', ')) + '" placeholder="5:100, 10:250"><label class="field-label">Рубежи рефералов: количество:DCP</label><input class="field" name="referral_milestones" value="' + esc((economy.referral_milestones || []).map(x => x.join(':')).join(', ')) + '" placeholder="5:300, 10:700"><button class="primary" type="submit" style="margin-top:10px">Сохранить экономику</button></form></div>' +
      '<div class="card"><b>Уровни DSS CLUB</b><form id="club-level-form"><label class="field-label">Код уровня (латиница)</label><input class="field" name="code" maxlength="16" pattern="[a-zA-Z0-9_]+" required placeholder="ELITE"><label class="field-label">Название уровня</label><input class="field" name="title" maxlength="48" required><div class="form-row"><div><label class="field-label">Завершённые заказы</label><input class="field" name="orders" type="number" min="0" value="0" required></div><div><label class="field-label">Lifetime DCP</label><input class="field" name="points" type="number" min="0" value="0" required></div></div><label class="field-label">Купившие рефералы</label><input class="field" name="referrals" type="number" min="0" value="0" required><label class="field-label">Привилегии (разделяй символом |)</label><input class="field" name="perks" maxlength="1000" placeholder="Эксклюзивный значок | Ранний доступ"><button class="primary" type="submit" style="margin-top:10px">Добавить уровень</button></form></div>' +
      '<div class="section-head"><h3 class="section-title">Текущие уровни</h3></div>' +
      (cfg.levels || []).map(x => '<article class="list-card"><div class="row"><b>' + esc(x.title) + '</b><span class="item-sub">' + esc(x.code) + '</span></div><div class="item-sub">' + esc(x.orders) + ' заказов · ' + esc(x.points) + ' Lifetime DCP · ' + esc(x.referrals || 0) + ' рефералов</div><button class="danger" data-action="delete-club-level" data-key="' + esc(x.code) + '" style="margin-top:8px">Удалить уровень</button></article>').join('') +
      '<div class="card"><b>Создать достижение</b><form id="club-achievement-form"><label class="field-label">Ключ (латиница)</label><input class="field" name="key" maxlength="48" pattern="[a-zA-Z0-9_]+" required placeholder="ten_orders"><label class="field-label">Название</label><input class="field" name="title" maxlength="96" required><label class="field-label">Описание</label><input class="field" name="description" maxlength="256" required><div class="form-row"><div><label class="field-label">Условие</label><select class="field" name="metric"><option value="orders">Завершённые заказы</option><option value="referrals">Купившие рефералы</option><option value="reviews">Опубликованные отзывы</option></select></div><div><label class="field-label">Количество</label><input class="field" name="target" type="number" min="1" max="1000000" value="1" required></div></div><div class="form-row"><div><label class="field-label">Награда DCP</label><input class="field" name="reward" type="number" min="0" max="1000000" value="0" required></div><div><label class="field-label">Косметическая награда</label><select class="field" name="reward_type"><option value="badge">Значок</option><option value="title">Титул</option></select></div></div><label class="field-label">Иконка</label><input class="field" name="icon" maxlength="16" value="🏆"><button class="primary" type="submit" style="margin-top:10px">Создать достижение</button></form></div>' +
      '<div class="section-head"><h3 class="section-title">Достижения</h3></div>' +
      (cfg.achievements || []).map(x => '<article class="list-card"><div class="row"><b>' + esc(x.icon || '✦') + ' ' + esc(x.title) + '</b><span class="item-sub">' + esc(x.metric) + ' · ' + esc(x.target) + '</span></div><div class="item-sub">' + esc(x.key) + ' · +' + esc(x.reward || 0) + ' DCP · ' + (x.active === false ? 'выключено' : 'активно') + '</div><button class="danger" data-action="delete-club-achievement" data-key="' + esc(x.key) + '" style="margin-top:8px">Удалить достижение</button></article>').join('') +
      '<div class="card"><b>Ручное начисление / списание DCP</b><form id="club-balance-form"><label class="field-label">Telegram ID пользователя</label><input class="field" name="user_id" type="number" min="1" required><label class="field-label">Количество DCP (минус = списать)</label><input class="field" name="amount" type="number" min="-10000000" max="10000000" required><label class="field-label">Причина операции</label><input class="field" name="reason" maxlength="256" required placeholder="Компенсация / бонус / корректировка"><button class="primary" type="submit" style="margin-top:10px">Изменить баланс</button></form></div>' +
      '<div class="card"><b>Создать задание</b><form id="club-task-form"><label class="field-label">Уникальный ключ (латиница)</label><input class="field" name="key" maxlength="48" pattern="[a-zA-Z0-9_]+" required placeholder="weekend_orders"><label class="field-label">Название</label><input class="field" name="title" maxlength="96" required><label class="field-label">Описание</label><input class="field" name="description" maxlength="256"><div class="form-row"><div><label class="field-label">Период</label><select class="field" name="period"><option value="daily">Ежедневное</option><option value="weekly">Еженедельное</option></select></div><div><label class="field-label">Действие</label><select class="field" name="event_type"><option value="orders">Завершённые заказы</option><option value="reviews">Опубликованные отзывы</option></select></div></div><div class="form-row"><div><label class="field-label">Цель</label><input class="field" name="target" type="number" min="1" max="100000" value="1" required></div><div><label class="field-label">Награда DCP</label><input class="field" name="reward" type="number" min="0" max="100000" value="30" required></div></div><label class="field-label">Минимальный ранг для доступа</label><select class="field" name="min_level">' + (cfg.levels || []).map(x => '<option value="' + esc(x.code) + '">' + esc(x.title) + '</option>').join('') + '</select><label class="field-label"><input type="checkbox" name="secret"> Секретное задание (не показывать до открытия)</label><button class="primary" type="submit" style="margin-top:10px">Создать задание</button></form></div>' +
      '<div class="section-head"><h3 class="section-title">Активные и сохранённые задания</h3></div>' +
      (state.adminClubTasks || []).map(t => '<article class="list-card club-task-admin" data-task="' + esc(t.key) + '"><div class="row"><b>' + esc(t.title) + '</b><span class="item-sub">' + esc(t.key) + '</span></div><div class="form-row"><div><label class="field-label">Название</label><input class="field" name="title" maxlength="96" value="' + esc(t.title) + '"></div><div><label class="field-label">Период</label><select class="field" name="period"><option value="daily" ' + (t.period === 'daily' ? 'selected' : '') + '>Ежедневное</option><option value="weekly" ' + (t.period === 'weekly' ? 'selected' : '') + '>Еженедельное</option></select></div></div><label class="field-label">Описание</label><input class="field" name="description" maxlength="256" value="' + esc(t.description) + '"><div class="form-row"><div><label class="field-label">Тип действия</label><select class="field" name="event_type"><option value="orders" ' + (t.event_type === 'orders' ? 'selected' : '') + '>Заказы</option><option value="reviews" ' + (t.event_type === 'reviews' ? 'selected' : '') + '>Отзывы</option></select></div><div><label class="field-label">Цель</label><input class="field" type="number" min="1" max="100000" name="target" value="' + esc(t.target) + '"></div></div><div class="form-row"><div><label class="field-label">Награда DCP</label><input class="field" type="number" min="0" max="100000" name="reward" value="' + esc(t.reward) + '"></div><div><label class="field-label">Статус</label><select class="field" name="active"><option value="true" ' + (t.active ? 'selected' : '') + '>Включено</option><option value="false" ' + (!t.active ? 'selected' : '') + '>Отключено</option></select></div></div><div class="form-row"><div><label class="field-label">Минимальный ранг</label><select class="field" name="min_level">' + (cfg.levels || []).map(x => '<option value="' + esc(x.code) + '" ' + (String(t.min_level || "MEMBER") === String(x.code) ? 'selected' : '') + '>' + esc(x.title) + '</option>').join('') + '</select></div><label class="field-label"><input type="checkbox" name="secret" ' + (t.secret ? 'checked' : '') + '> Секретное</label></div><div class="row"><button class="small-button" data-action="save-club-task">Сохранить</button><button class="danger" data-action="delete-club-task">Удалить</button></div></article>').join('') +
      '<div class="card"><b>Создать косметику / титул</b><form id="club-cosmetic-form"><label class="field-label">Ключ</label><input class="field" name="key" maxlength="48" pattern="[a-zA-Z0-9_]+" required placeholder="founder_title"><label class="field-label">Название</label><input class="field" name="title" maxlength="96" required><div class="form-row"><div><label class="field-label">Тип</label><select class="field" name="kind"><option value="title">Титул</option><option value="badge">Значок</option><option value="frame">Рамка аватара</option><option value="avatar">Аватарка</option><option value="effect">Эффект</option><option value="card">Карточка</option></select></div><div><label class="field-label">Иконка / эмодзи</label><input class="field" name="icon" maxlength="16" value="✦"></div></div><div class="form-row"><div><label class="field-label">Редкость</label><select class="field" name="rarity"><option value="common">Обычная</option><option value="rare">Редкая</option><option value="epic">Эпическая</option><option value="legendary">Легендарная</option></select></div><div><label class="field-label">Описание</label><input class="field" name="description" maxlength="256"></div></div><label class="field-label">Фотография / картинка из галереи (для аватарки)</label><input class="field" name="cosmetic_image" type="file" accept="image/jpeg,image/png,image/webp"><div class="item-sub">Можно выбрать JPG, PNG или WEBP до 5 МБ. Изображение загрузится на сервер.</div><div class="form-row"><div><label class="field-label">Цвет рамки / акцент</label><input class="field" name="card_accent" type="color" value="#c49aff"></div><div><label class="field-label">Внутренний цвет рамки</label><input class="field" name="card_primary" type="color" value="#241333"></div></div><label class="field-label">Стиль анимации рамки</label><select class="field" name="card_animation"><option value="pulse">Пульсация</option><option value="orbit">Орбита</option><option value="sheen">Световой блик</option><option value="shimmer">Мерцание</option><option value="ember">Искры</option><option value="rainbow">Радужный неон</option><option value="none">Без анимации</option></select><label class="field-label">Автоматически выдавать начиная с ранга</label><select class="field" name="requirement_level">' + (cfg.levels || []).map(x => '<option value="' + esc(x.code) + '">' + esc(x.title) + '</option>').join('') + '</select><button class="primary" type="submit" style="margin-top:10px">Создать косметику</button></form></div>' +
      '<div class="card exclusive-card-builder"><b>Конструктор эксклюзивных карточек клуба</b><p class="item-sub">Собственная палитра, анимация и условия автоматического получения. Карточку также можно выдать вручную любому пользователю.</p><form id="exclusive-card-form"><div class="exclusive-preview-wrap"><div class="field-label">Предпросмотр · обновляется сразу</div><section id="exclusive-card-preview" class="dss-membership-card dss-card-ambassador club-card-enter"><div class="dss-card-glow"></div><div class="dss-card-orbit dss-card-orbit-a"></div><div class="dss-card-orbit dss-card-orbit-b"></div><svg class="dss-card-ornament" viewBox="0 0 360 230" preserveAspectRatio="none" aria-hidden="true"><path d="M-20 180 Q75 100 135 145 T270 75 T390 8"/><path d="M-20 205 Q80 120 145 165 T280 95 T390 30"/></svg><div class="dss-card-top"><span>DSS CLUB</span><span class="dss-card-edition">EXCLUSIVE EDITION</span></div><div class="dss-card-main"><div class="dss-card-copy"><div class="dss-card-kicker">YOUR EXCLUSIVE CARD</div><div class="dss-card-level" data-preview-title>FOUNDER EDITION</div><div class="dss-card-title">✦ EXCLUSIVE MEMBER</div></div><div class="dss-card-crest-wrap"><div class="dss-card-custom-crest" data-preview-icon>✦</div></div></div><div class="dss-card-balance-row"><div><div class="dss-card-label">CARD DESIGN PREVIEW</div><div class="dss-card-balance">DSS<small> CLUB</small></div></div><div class="dss-card-status"><span class="dss-status-dot"></span>EXCLUSIVE</div></div><div class="dss-card-progress"><div style="width:72%"></div></div><div class="dss-card-footer"><span>LIMITED SERIES</span><b>PREVIEW</b><span class="dss-card-next" data-preview-description>Твоя эксклюзивная карточка</span></div></section><div class="item-sub">Так карточка будет выглядеть в профиле после выдачи и экипировки.</div></div><label class="field-label">Ключ карточки</label><input class="field" name="key" maxlength="48" pattern="[a-zA-Z0-9_]+" required placeholder="purple_founder"><label class="field-label">Название</label><input class="field" name="title" maxlength="96" required placeholder="FOUNDER EDITION"><label class="field-label">Описание</label><input class="field" name="description" maxlength="256" placeholder="Эксклюзивная карточка основателя"><label class="field-label">Герб / иконка карты</label><select class="field" name="icon"><option value="✦">✦ Кристалл</option><option value="♛">♛ Корона</option><option value="♜">♜ Башня</option><option value="✧">✧ Звезда</option><option value="⚜">⚜ Лилия</option><option value="◈">◈ Ромб</option><option value="☯">☯ Символ</option><option value="♢">♢ Драгоценность</option><option value="⬡">⬡ Гексагон</option><option value="✪">✪ Эмблема</option></select><div class="exclusive-palette"><label>Основной цвет<input type="color" name="card_primary" value="#26133b"></label><select class="field rainbow-mode" name="card_primary_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Фон<input type="color" name="card_secondary" value="#0b0812"></label><select class="field rainbow-mode" name="card_secondary_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Неон<input type="color" name="card_accent" value="#c49aff"></label><select class="field rainbow-mode" name="card_accent_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Орнамент<input type="color" name="card_ornament" value="#ffffff"></label><select class="field rainbow-mode" name="card_ornament_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Текст<input type="color" name="card_text" value="#f8f5ff"></label><select class="field rainbow-mode" name="card_text_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select></div><label class="field-label">Анимация</label><select class="field" name="card_animation"><option value="pulse">Пульсирующее свечение</option><option value="sheen">Световой блик</option><option value="aurora">Северное сияние</option><option value="scan">Неоновое сканирование</option><option value="shimmer">Мерцающие частицы</option><option value="orbit">Орбитальные кольца</option><option value="ember">Живые искры</option><option value="none">Без анимации</option></select><label class="field-label">Шрифт карточки</label><select class="field" name="card_font"><option value="orbitron">Orbitron · Tech</option><option value="rajdhani">Rajdhani · Futuristic</option><option value="exo2">Exo 2 · Modern</option><option value="montserrat">Montserrat · Clean</option><option value="georgia">Georgia · Classic</option><option value="mono">Monospace · Terminal</option></select><label class="field-label">Лимит выпуска карточек</label><input class="field" name="max_supply" type="number" min="0" max="100000" value="0"><div class="item-sub">0 — без лимита. После выпуска последней карточки автоматическая и ручная выдача блокируются.</div><label class="field-label">Условие получения</label><select class="field" name="requirement_type"><option value="none">Без условия</option><option value="orders">Завершённые заказы</option><option value="lifetime_dcp">Всего заработано DCP</option><option value="referrals">Купившие рефералы</option></select><label class="field-label">Необходимое количество</label><input class="field" name="requirement_value" type="number" min="0" max="100000000" value="0"><label class="field-label">Минимальный ранг для выдачи</label><select class="field" name="requirement_level">' + (cfg.levels || []).map(x => '<option value="' + esc(x.code) + '">' + esc(x.title) + '</option>').join('') + '</select><button class="primary" type="submit" style="margin-top:12px">Создать эксклюзивную карточку</button></form></div>' +
      '<div class="card"><b>Выдать косметику пользователю</b><form id="club-grant-form"><label class="field-label">Telegram ID пользователя</label><input class="field" name="user_id" type="number" min="1" required><label class="field-label">Предмет</label><select class="field" name="cosmetic_key">' + (state.adminClubCosmetics || []).filter(x => x.active).map(x => '<option value="' + esc(x.key) + '">' + esc(x.title) + ' · ' + esc(x.kind) + '</option>').join('') + '</select><button class="primary" type="submit" style="margin-top:10px" ' + (!(state.adminClubCosmetics || []).length ? 'disabled' : '') + '>Выдать предмет</button></form></div>' +
      '<div class="card"><b>Забрать косметику у пользователя</b><form id="club-revoke-form"><label class="field-label">Telegram ID пользователя</label><input class="field" name="user_id" type="number" min="1" required><label class="field-label">Предмет</label><select class="field" name="cosmetic_key">' + (state.adminClubCosmetics || []).map(x => '<option value="' + esc(x.key) + '">' + esc(x.title) + ' · ' + esc(x.kind) + '</option>').join('') + '</select><button class="danger" type="submit" style="margin-top:10px" ' + (!(state.adminClubCosmetics || []).length ? 'disabled' : '') + '>Забрать предмет</button></form></div>' +
      '<div class="section-head"><h3 class="section-title">Каталог косметики</h3></div>' +
      (state.adminClubCosmetics || []).map(x => '<article class="list-card club-cosmetic-admin" data-key="' + esc(x.key) + '" data-kind="' + esc(x.kind) + '"><div class="row"><b>' + esc(x.icon) + ' ' + esc(x.title) + '</b><span class="item-sub">' + esc(x.kind) + ' · ' + esc(x.rarity) + ' · ' + (x.kind === 'card' ? (Number(x.max_supply || 0) ? 'выпущено ' + Number(x.issued_count || 0) + '/' + Number(x.max_supply) : 'без лимита · ' + Number(x.issued_count || 0) + ' выдано') + ' · ' : '') + (x.active ? 'активно' : 'выключено') + '</span></div><label class="field-label">Название</label><input class="field" name="title" maxlength="96" value="' + esc(x.title) + '"><label class="field-label">Описание</label><input class="field" name="description" maxlength="256" value="' + esc(x.description || '') + '">' + (x.kind === 'avatar' ? '<label class="field-label">Загрузить / заменить фото из галереи</label><input class="field" type="file" accept="image/jpeg,image/png,image/webp" data-club-cosmetic-image="' + esc(x.key) + '">' : '') + '<div class="form-row"><div><label class="field-label">Иконка</label><input class="field" name="icon" maxlength="16" value="' + esc(x.icon) + '"></div><div><label class="field-label">Редкость</label><select class="field" name="rarity"><option value="common" ' + (x.rarity === 'common' ? 'selected' : '') + '>Обычная</option><option value="rare" ' + (x.rarity === 'rare' ? 'selected' : '') + '>Редкая</option><option value="epic" ' + (x.rarity === 'epic' ? 'selected' : '') + '>Эпическая</option><option value="legendary" ' + (x.rarity === 'legendary' ? 'selected' : '') + '>Легендарная</option></select></div></div>' + (x.kind === 'card' ? '<div class="exclusive-palette"><label>Основной<input type="color" name="card_primary" value="' + esc(x.card_primary || '#26133b') + '"></label><select class="field rainbow-mode" name="card_primary_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Фон<input type="color" name="card_secondary" value="' + esc(x.card_secondary || '#0b0812') + '"></label><select class="field rainbow-mode" name="card_secondary_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Неон<input type="color" name="card_accent" value="' + esc(x.card_accent || '#c49aff') + '"></label><select class="field rainbow-mode" name="card_accent_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Орнамент<input type="color" name="card_ornament" value="' + esc(x.card_ornament || '#ffffff') + '"></label><select class="field rainbow-mode" name="card_ornament_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select><label>Текст<input type="color" name="card_text" value="' + esc(x.card_text || '#f8f5ff') + '"></label><select class="field rainbow-mode" name="card_text_mode"><option value="solid">Обычный</option><option value="rainbow">Радужный</option></select></div><label class="field-label">Анимация</label><select class="field" name="card_animation"><option value="pulse" ' + (x.card_animation === 'pulse' ? 'selected' : '') + '>Пульс</option><option value="sheen" ' + (x.card_animation === 'sheen' ? 'selected' : '') + '>Блик</option><option value="aurora" ' + (x.card_animation === 'aurora' ? 'selected' : '') + '>Сияние</option><option value="scan" ' + (x.card_animation === 'scan' ? 'selected' : '') + '>Сканирование</option><option value="shimmer" ' + (x.card_animation === 'shimmer' ? 'selected' : '') + '>Частицы</option><option value="orbit" ' + (x.card_animation === 'orbit' ? 'selected' : '') + '>Орбита</option><option value="ember" ' + (x.card_animation === 'ember' ? 'selected' : '') + '>Искры</option><option value="none" ' + (x.card_animation === 'none' ? 'selected' : '') + '>Без анимации</option></select><label class="field-label">Шрифт</label><select class="field" name="card_font"><option value="orbitron" ' + (x.card_font === 'orbitron' ? 'selected' : '') + '>Orbitron</option><option value="rajdhani" ' + (x.card_font === 'rajdhani' ? 'selected' : '') + '>Rajdhani</option><option value="exo2" ' + (x.card_font === 'exo2' ? 'selected' : '') + '>Exo 2</option><option value="montserrat" ' + (x.card_font === 'montserrat' ? 'selected' : '') + '>Montserrat</option><option value="georgia" ' + (x.card_font === 'georgia' ? 'selected' : '') + '>Georgia</option><option value="mono" ' + (x.card_font === 'mono' ? 'selected' : '') + '>Mono</option></select><label class="field-label">Лимит выпуска (0 — без лимита)</label><input class="field" name="max_supply" type="number" min="0" max="100000" value="' + Number(x.max_supply || 0) + '"><div class="item-sub">Выпущено: ' + Number(x.issued_count || 0) + (Number(x.max_supply || 0) ? ' / ' + Number(x.max_supply) : ' · без лимита') + '</div>' : '') + '<div class="row"><button class="small-button" data-action="save-club-cosmetic">Сохранить</button><button class="small-button" data-action="toggle-club-cosmetic" data-key="' + esc(x.key) + '" data-active="' + (!x.active) + '">' + (x.active ? 'Отключить' : 'Включить') + '</button><button class="danger" data-action="delete-club-cosmetic" data-key="' + esc(x.key) + '">Удалить</button></div></article>').join('') +
      '<div class="item-sub">Квесты поддерживают события «завершённый заказ» и «опубликованный отзыв». Достижения и уровни редактируются в JSON выше; титулы и косметику можно создавать здесь и выдавать конкретным пользователям.</div>';
  } else if(state.adminTab==='support'){body=renderAdminSupport();} else if(state.adminTab==='customers'){body=renderCustomerAnalytics();} else if (state.adminTab === 'stats') {
    const s = state.adminStats;
    body = '<div class="row" style="margin:12px 0"><b>Период</b><select class="field" id="stats-period"><option value="today" ' + ((state.statsPeriod || "30d") === "today" ? "selected" : "") + '>Сегодня</option><option value="yesterday" ' + (state.statsPeriod === "yesterday" ? "selected" : "") + '>Вчера</option><option value="7d" ' + (state.statsPeriod === "7d" ? "selected" : "") + '>7 дней</option><option value="30d" ' + ((state.statsPeriod || "30d") === "30d" ? "selected" : "") + '>30 дней</option><option value="all" ' + (state.statsPeriod === "all" ? "selected" : "") + '>Всё время</option></select></div>' + (s ? '<div class="metric-grid"><div class="metric"><div class="metric-value">' + s.total_users + '</div><div class="metric-label">Пользователей</div></div><div class="metric"><div class="metric-value">' + s.total_orders + '</div><div class="metric-label">Выполнено заказов</div></div><div class="metric"><div class="metric-value">' + s.pending_orders + '</div><div class="metric-label">Заказов в работе</div></div><div class="metric"><div class="metric-value">' + money(s.total_revenue) + '</div><div class="metric-label">Выручка за период</div></div><div class="metric"><div class="metric-value">' + money(s.total_cost) + '</div><div class="metric-label">Себестоимость</div></div><div class="metric"><div class="metric-value">' + (s.gross_profit == null ? '—' : money(s.gross_profit)) + '</div><div class="metric-label">Валовая прибыль</div></div></div><div class="card"><div class="summary-line"><span>За сутки</span><b>' + money(s.revenue_day) + '</b></div><div class="summary-line"><span>За неделю</span><b>' + money(s.revenue_week) + '</b></div><div class="summary-line"><span>Средний чек</span><b>' + money(s.avg_check) + '</b></div><div class="summary-line"><span>Учтено себестоимости</span><b>' + s.cost_coverage + '%</b></div><div class="summary-line"><span>Проданные единицы без закупочной цены</span><b>' + s.untracked_units + '</b></div><div class="divider"></div><b>Топ продаж по количеству</b>' + (s.top_products || []).map((p, i) => '<div class="summary-line"><span>' + (i + 1) + '. ' + esc(p.brand) + ' — ' + esc(p.flavor) + '</span><b>' + p.quantity + ' шт.</b></div>').join('') + '<div class="divider"></div><b>Самые прибыльные товары</b>' + (s.top_profit_products || []).map((p, i) => '<div class="summary-line"><span>' + (i + 1) + '. ' + esc(p.brand) + ' — ' + esc(p.flavor) + '</span><b>' + (p.cost_tracked ? money(p.profit) : "Нет закупки") + '</b></div>').join('') + '</div>' : '<div class="empty">Загружаем статистику…</div>');
  } else if (state.adminTab === 'broadcast') {
    body = '<div class="card"><b>📢 Рассылка пользователям</b><p class="item-sub">Сообщение будет отправлено пользователям, доступным боту. Не используй рассылку для частых уведомлений.</p><form id="broadcast-form"><label class="field-label">Текст сообщения</label><textarea class="field" name="text" required maxlength="4000" placeholder="Текст рассылки…"></textarea><button class="primary" type="submit" style="margin-top:12px">Запустить рассылку</button></form></div>';
  } else if (state.adminTab === 'mirrors') {
    const settings = state.adminMirrorSettings || {};
    const ranks = settings.available_ranks || ['MEMBER','ACTIVE','PREMIUM','VIP','LEGEND','AMBASSADOR'];
    body = '<form id="mirror-settings-form" class="card"><b>DSS MIRRORS CONTROL</b><label class="field-label">Создание зеркал</label><select class="field" name="enabled"><option value="true" ' + (settings.enabled ? 'selected' : '') + '>Включено</option><option value="false" ' + (!settings.enabled ? 'selected' : '') + '>Выключено</option></select><label class="field-label">Минимальный ранг</label><select class="field" name="min_rank">' + ranks.map(rank => '<option value="' + esc(rank) + '" ' + (settings.min_rank === rank ? 'selected' : '') + '>' + esc(rank) + '</option>').join('') + '</select><label class="field-label">Награда за успешное подключение, DCP</label><input class="field" name="creation_reward" type="number" min="0" max="100000000" value="' + Number(settings.creation_reward || 0) + '" required><label class="field-label">Награда за завершённый заказ другого покупателя, DCP</label><input class="field" name="order_reward" type="number" min="0" max="100000000" value="' + Number(settings.order_reward || 0) + '" required><button class="primary full-button" type="submit" style="margin-top:12px">Сохранить настройки</button></form>' +
      '<div class="section-head"><h2 class="section-title">Все зеркала</h2><button class="mini-link" data-action="reload-admin">Обновить</button></div>' +
      ((state.adminMirrors || []).map(m => '<article class="list-card"><div class="row"><b>@' + esc(m.username) + '</b><span class="status ' + (m.status === 'active' ? 'approved' : m.status === 'banned' ? 'rejected' : 'pending') + '">' + esc(m.status) + '</span></div><div class="item-sub">Mirror #' + m.id + ' · владелец: ' + m.owner_id + ' · Telegram ID: ' + m.telegram_bot_id + '</div><div class="item-sub">Заказов: ' + Number(m.stats?.orders || 0) + ' · завершено: ' + Number(m.stats?.completed || 0) + ' · покупателей: ' + Number(m.stats?.customers || 0) + ' · оборот: ' + Number(m.stats?.revenue || 0).toLocaleString('ru-RU') + ' ₽ · DCP владельца: ' + Number(m.stats?.dcp_earned || 0).toLocaleString('ru-RU') + '</div>' + (m.last_error ? '<div class="item-sub">' + esc(m.last_error) + '</div>' : '') + '<div class="row" style="margin-top:10px">' + (m.status === 'active' ? '<button class="small-button" data-action="mirror-admin-status" data-id="' + m.id + '" data-status="disabled">Отключить</button>' : '') + (m.status !== 'banned' ? '<button class="danger" data-action="mirror-admin-status" data-id="' + m.id + '" data-status="banned">Заблокировать</button>' : '') + (m.status === 'banned' || m.status === 'disabled' || m.status === 'error' ? '<button class="small-button" data-action="mirror-admin-status" data-id="' + m.id + '" data-status="pending">Повторить подключение / разблокировать</button>' : '') + '</div>' + '</article>').join('') || '<div class="empty">Зеркал пока нет.</div>') + '<div class="section-head"><h2 class="section-title">Журнал событий</h2></div>' + ((state.adminMirrorEvents || []).map(e => '<div class="summary-line"><span><b>' + esc(e.event_type) + '</b><div class="item-sub">Mirror #' + esc(e.mirror_id ?? '—') + ' · actor ' + esc(e.actor_id ?? '—') + ' · ' + dateText(e.created_at) + '</div></span><span class="item-sub">' + esc(e.details || '') + '</span></div>').join('') || '<div class="empty">Событий пока нет.</div>');
  }
  return '<div class="section-head"><div><h1 class="section-title">Админ-панель</h1><div class="section-sub">Управление магазином</div></div><button class="mini-link" data-action="go" data-page="profile">Закрыть</button></div>' + adminTabs() + '<div id="admin-body">' + body + '</div>';
}

async function uploadClubCosmeticImage(cosmeticKey, file) {
  if (!file) return;
  const body = new FormData();
  body.append('file', file);
  const headers = {};
  if (initData) headers['X-Init-Data'] = initData;
  const send = () => fetch('/api/admin/club/cosmetics/' + encodeURIComponent(cosmeticKey) + '/image', { method: 'POST', headers, body, credentials: 'include' });
  let response = await send();
  let result = await response.json().catch(() => ({}));
  if (response.status === 428 && result.detail === 'CAPTCHA_REQUIRED') {
    await showCaptcha();
    response = await send();
    result = await response.json().catch(() => ({}));
  }
  if (!response.ok) throw new Error(result.detail || 'Не удалось загрузить аватарку.');
  return result;
}

async function uploadProductImages(productId, files) {
  if (!files || !files.length) return;
  if (files.length > 5) throw new Error('Можно выбрать не больше 5 фотографий.');
  const body = new FormData();
  Array.from(files).forEach(file => body.append('files', file));
  const headers = {};
  if (initData) headers['X-Init-Data'] = initData;
  const send = () => fetch('/api/admin/products/' + productId + '/images', { method: 'POST', headers, body, credentials: 'include' });
  let response = await send();
  let result = await response.json().catch(() => ({}));
  if (response.status === 428 && result.detail === 'CAPTCHA_REQUIRED') {
    await showCaptcha();
    response = await send();
    result = await response.json().catch(() => ({}));
  }
  if (!response.ok) throw new Error(result.detail || 'Не удалось загрузить фотографии.');
  return result;
}

async function loadBase() {
  // Issue/expire the monthly club coupon before loading the cart so stale codes are removed first.
  state.club = await api('/api/club');
  const result = await Promise.all([api('/api/categories'), api('/api/products'), api('/api/cart'), api('/api/profile'), api('/api/club/activities')]);
  state.categories = result[0]; state.products = result[1]; state.cart = result[2]; state.profile = result[3];
  state.clubActivities = result[4];
  state.user.is_admin = !!result[3].is_admin;
  applyClubTheme();
}
async function loadAdminTab(tab) {
  state.adminTab = tab;
  if (tab === 'orders') state.adminOrders = await api('/api/admin/orders');
  if (tab === 'products') state.adminProducts = await api('/api/admin/products');
  if (tab === 'users') state.adminUsers = await api('/api/admin/users' + (state.adminQuery ? '?q=' + encodeURIComponent(state.adminQuery) : ''));
  if (tab === 'promos') {
    const promoData = await Promise.all([api('/api/admin/promos'), api('/api/admin/products')]);
    state.adminPromos = promoData[0]; state.adminProducts = promoData[1];
  }
  if (tab === 'reviews') state.adminReviews = await api('/api/admin/reviews');
  if (tab === 'club') {
    const data = await Promise.all([api('/api/admin/club/tasks'), api('/api/admin/club/config'), api('/api/admin/club/cosmetics')]);
    state.adminClubTasks = data[0]; state.adminClubConfig = data[1]; state.adminClubCosmetics = data[2];
  }
  if (tab === 'stats') state.adminStats = await api('/api/admin/stats?period=' + encodeURIComponent(state.statsPeriod || '30d'));
  if(tab==='support') state.adminSupportTickets=await api('/api/admin/support/tickets');
  if(tab==='customers') state.customerAnalytics=await api('/api/admin/analytics/customers?period='+encodeURIComponent(state.customerPeriod||'all'));
  if(tab==='mirrors'){const data=await Promise.all([api('/api/admin/mirrors/settings'),api('/api/admin/mirrors'),api('/api/admin/mirrors/events')]);state.adminMirrorSettings=data[0];state.adminMirrors=data[1].mirrors||[];state.adminMirrorEvents=data[2].events||[];}
}
async function loadPage(page) {
  if (page === 'orders') state.orders = await api('/api/orders');
  if (page === 'favorites') state.favorites = await api('/api/favorites');
  if (page === 'profile') state.profile = await api('/api/profile');
  if (page === 'mirrors') state.mirrorData = await api('/api/mirrors');
  if(page==='support') state.supportTickets=await api('/api/support/tickets');
  if(page==='achievements') state.clubActivities=await api('/api/club/activities');
  if(page==='dssid'||page==='showcase'){const d=await Promise.all([api('/api/id/me'),api('/api/club/activities'),api('/api/club'),api('/api/profile')]);state.dssIdentity=d[0];state.clubActivities=d[1];state.club=d[2];state.profile=d[3];}
  if (page === 'club') { const data = await Promise.all([api('/api/club/activities'), api('/api/club')]); state.clubActivities = data[0]; state.club = data[1]; applyClubTheme(); }
  if (page === 'promos') state.promos = await api('/api/promos');
  if (page === 'leaders') {
    const data = await api(state.leaderKind === 'refs' ? '/api/topref' : '/api/top');
    if (state.leaderKind === 'refs') state.topref = data; else state.top = data;
  }
  if (page === 'admin') await loadAdminTab(state.adminTab);
}
async function go(page) {
  state.page = page;
  render();
  try { await loadPage(page); render(); }
  catch (error) { toast(error.message || 'Не удалось загрузить страницу.'); }
}
async function refreshCart() {
  state.cart = await api('/api/cart');
}

async function action(button) {
  const name = button.dataset.action;
  const id = Number(button.dataset.id || 0);
  if (name === 'go') { await go(button.dataset.page); return; }
  if (name === 'category') { state.category = id; render(); return; }
  if (name === 'view-product') { state.galleryIndex = 0; renderProductGallery(id); return; }
  if (name === 'product-details') { renderProductDetails(id); return; }
  if (name === 'gallery-close') { document.getElementById('modal-root').innerHTML = ''; state.galleryProductId = 0; return; }
  if (name === 'gallery-prev' || name === 'gallery-next' || name === 'gallery-select') {
    const product = state.products.find(p => p.id === state.galleryProductId);
    if (!product || !product.images || !product.images.length) return;
    if (name === 'gallery-prev') state.galleryIndex = Math.max(0, state.galleryIndex - 1);
    else if (name === 'gallery-next') state.galleryIndex = Math.min(product.images.length - 1, state.galleryIndex + 1);
    else state.galleryIndex = Math.max(0, Math.min(product.images.length - 1, Number(button.dataset.index)));
    renderProductGallery(product.id);
    return;
  }
  if (name === 'favorite-toggle') {
    try { await api('/api/favorites/toggle', { method: 'POST', body: JSON.stringify({ product_id: id }) }); state.favorites = await api('/api/favorites'); render(); toast(state.favorites.some(p => p.id === id) ? 'Добавлено в избранное' : 'Убрано из избранного'); } catch (error) { toast(error.message); } return;
  }
  if (name === 'reload-favorites') { try { state.favorites = await api('/api/favorites'); render(); } catch (error) { toast(error.message); } return; }
  if (name === 'add-cart') {
    try { state.cart = await api('/api/cart/add', { method: 'POST', body: JSON.stringify({ product_id: id }) }); state.products = await api('/api/products'); haptic('light'); render(); toast('Добавлено в корзину'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'increase-cart' || name === 'decrease-cart') {
    const item = (state.cart.items || []).find(i => i.product_id === id);
    if (!item) return;
    const quantity = Number(item.quantity || 1) + (name === 'increase-cart' ? 1 : -1);
    try {
      state.cart = await api('/api/cart/quantity', { method: 'POST', body: JSON.stringify({ product_id: id, quantity }) });
      state.products = await api('/api/products');
      render();
    } catch (error) { toast(error.message); }
    return;
  }
  if (name === 'remove-cart') {
    try { await api('/api/cart/remove', { method: 'POST', body: JSON.stringify({ product_id: id }) }); await refreshCart(); render(); toast('Товар убран'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'clear-cart') {
    const clear = async () => { try { await api('/api/cart/clear', { method: 'POST' }); await refreshCart(); render(); toast('Корзина очищена'); } catch (error) { toast(error.message); } };
    if (tg && tg.showConfirm) tg.showConfirm('Очистить корзину?', ok => { if (ok) clear(); });
    else if (confirm('Очистить корзину?')) await clear();
    return;
  }
  if (name === 'copy-ref') {
    const input = document.getElementById('ref-link');
    try { await navigator.clipboard.writeText(input.value); toast('Ссылка скопирована'); }
    catch (_e) { input.select(); document.execCommand('copy'); toast('Ссылка скопирована'); }
    return;
  }
  if (name === 'share-ref') {
    const link = state.profile && state.profile.ref_link;
    if (!link) { toast('Ссылка появится после запуска бота'); return; }
    if (tg && tg.openTelegramLink) tg.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent('Мой магазин'));
    else if (navigator.share) navigator.share({ title: 'Dead Smoke Store', text: 'Заходи в магазин по моей ссылке', url: link }).catch(() => {});
    else { try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована'); } catch (_e) { toast(link); } }
    return;
  }
  if (name === 'leaders') { state.leaderKind = button.dataset.kind === 'refs' ? 'refs' : 'buyers'; await go('leaders'); return; }
  if (name === 'write-review') { state.reviewOrder = id; render(); return; }
  if (name === 'reload-orders') { try { state.orders = await api('/api/orders'); render(); } catch (error) { toast(error.message); } return; }
  if (name === 'use-promo') {
    try { await api('/api/promo/apply', { method: 'POST', body: JSON.stringify({ code: button.dataset.code }) }); await refreshCart(); await go('cart'); toast('Промокод добавлен'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'use-club-dcp') {
    try { state.cart = await api('/api/club/redeem', { method: 'POST', body: JSON.stringify({ points: Number(state.cart.club_max_points || 0) }) }); render(); toast('Клубная скидка применена'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'remove-club-dcp') {
    try { state.cart = await api('/api/club/redeem/remove', { method: 'POST' }); render(); toast('Списание DCP отменено'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'remove-cart-promo') {
    try { await api('/api/promo/remove', { method: 'POST', body: JSON.stringify({ code: button.dataset.code }) }); await refreshCart(); render(); toast('Промокод убран'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'admin-tab') { try { await loadAdminTab(button.dataset.tab); render(); } catch (error) { toast(error.message); } return; }
  if (name === 'reload-admin') { try { await loadAdminTab(state.adminTab); render(); } catch (error) { toast(error.message); } return; }
  if (name === 'mirror-admin-status') {
    try { await api('/api/admin/mirrors/' + id + '/status', { method: 'POST', body: JSON.stringify({ status: button.dataset.status }) }); await loadAdminTab('mirrors'); render(); toast('Статус зеркала обновлён'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'mirror-owner-status') {
    try { await api('/api/mirrors/' + id + '/status', { method: 'POST', body: JSON.stringify({ status: button.dataset.status }) }); state.mirrorData = await api('/api/mirrors'); render(); toast('Статус зеркала обновлён'); }
    catch (error) { toast(error.message); }
    return;
  }
  if(name==='toggle-public-id'){try{state.dssIdentity=await api('/api/id/me',{method:'PUT',body:JSON.stringify({public_enabled:!state.dssIdentity.public_enabled,showcase_keys:state.dssIdentity.showcase_keys||[]})});render();}catch(e){toast(e.message);}return;}
  if(name==='save-showcase'){try{const keys=Array.from(document.querySelectorAll('[data-showcase-key]:checked')).map(x=>x.dataset.showcaseKey);state.dssIdentity=await api('/api/id/me',{method:'PUT',body:JSON.stringify({public_enabled:!!state.dssIdentity.public_enabled,showcase_keys:keys})});render();toast('SHOWCASE сохранён');}catch(e){toast(e.message);}return;}
  if(name==='close-support-ticket'){if(!confirm('Закрыть обращение?'))return;try{await api('/api/admin/support/tickets/'+id+'/close',{method:'POST'});await loadAdminTab('support');render();}catch(e){toast(e.message);}return;}
  if(name==='reload-support'){try{state.supportTickets=await api('/api/support/tickets');render();}catch(e){toast(e.message);}return;}
  if (name === 'equip-club-cosmetic') {
    try { await api('/api/club/cosmetic/equip', { method: 'POST', body: JSON.stringify({ key: button.dataset.key }) }); state.clubActivities = await api('/api/club/activities'); applyClubTheme(); render(); toast('Косметика применена'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'unequip-club-cosmetic') {
    try { await api('/api/club/cosmetic/equip', { method: 'POST', body: JSON.stringify({ key: '', kind: button.dataset.kind || 'card' }) }); state.clubActivities = await api('/api/club/activities'); applyClubTheme(); render(); toast('Косметика снята'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'equip-club-title') {
    try { await api('/api/club/title', { method: 'POST', body: JSON.stringify({ title_key: button.dataset.key }) }); state.clubActivities = await api('/api/club/activities'); render(); toast('Титул установлен'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'save-club-task') {
    const card = button.closest('.club-task-admin');
    const payload = {
      title: card.querySelector('[name="title"]').value,
      description: card.querySelector('[name="description"]').value,
      period: card.querySelector('[name="period"]').value,
      event_type: card.querySelector('[name="event_type"]').value,
      target: Number(card.querySelector('[name="target"]').value),
      reward: Number(card.querySelector('[name="reward"]').value),
      active: card.querySelector('[name="active"]').value === 'true', min_level: card.querySelector('[name="min_level"]').value, secret: card.querySelector('[name="secret"]').checked
    };
    try { await api('/api/admin/club/tasks/' + encodeURIComponent(card.dataset.task), { method: 'PUT', body: JSON.stringify(payload) }); await loadAdminTab('club'); render(); toast('Задание DSS CLUB сохранено'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'delete-club-task') {
    if (!confirm('Удалить задание и его историю прогресса?')) return;
    try { await api('/api/admin/club/tasks/' + encodeURIComponent(button.closest('.club-task-admin').dataset.task), { method: 'DELETE' }); await loadAdminTab('club'); render(); toast('Задание удалено'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'delete-club-level') {
    if (!confirm('Удалить уровень из системы?')) return;
    try {
      const config = state.adminClubConfig || {};
      config.levels = (config.levels || []).filter(x => x.code !== button.dataset.key);
      if (!config.levels.length) throw new Error('В клубе должен остаться хотя бы один уровень.');
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Уровень удалён');
    } catch (error) { toast(error.message); }
    return;
  }
  if (name === 'delete-club-achievement') {
    if (!confirm('Удалить достижение из правил клуба? Уже полученные награды и записи пользователей останутся в истории.')) return;
    try {
      const config = state.adminClubConfig || {};
      config.achievements = (config.achievements || []).filter(x => x.key !== button.dataset.key);
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Достижение удалено');
    } catch (error) { toast(error.message); }
    return;
  }
  if (name === 'save-club-cosmetic') {
    const card = button.closest('.club-cosmetic-admin');
    const payload = {
      title: card.querySelector('[name="title"]').value,
      description: card.querySelector('[name="description"]').value,
      icon: card.querySelector('[name="icon"]').value,
      rarity: card.querySelector('[name="rarity"]').value
    };
    if (card.dataset.kind === 'card') {
      for (const field of ['card_primary','card_secondary','card_accent','card_ornament','card_text']) {
        const mode = card.querySelector('[name="' + field + '_mode"]');
        payload[field] = mode && mode.value === 'rainbow' ? 'rainbow' : card.querySelector('[name="' + field + '"]').value;
      }
      payload.card_animation = card.querySelector('[name="card_animation"]').value;
      payload.card_font = card.querySelector('[name="card_font"]').value;
      payload.max_supply = Number(card.querySelector('[name="max_supply"]').value);
    }
    try { await api('/api/admin/club/cosmetics/' + encodeURIComponent(card.dataset.key), { method: 'PUT', body: JSON.stringify(payload) }); await loadAdminTab('club'); render(); toast('Косметика сохранена'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'toggle-club-cosmetic') {
    try { await api('/api/admin/club/cosmetics/' + encodeURIComponent(button.dataset.key), { method: 'PUT', body: JSON.stringify({ active: button.dataset.active === 'true' }) }); await loadAdminTab('club'); render(); toast('Статус косметики изменён'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'delete-club-cosmetic') {
    if (!confirm('Удалить косметический предмет?')) return;
    try { await api('/api/admin/club/cosmetics/' + encodeURIComponent(button.dataset.key), { method: 'DELETE' }); await loadAdminTab('club'); render(); toast('Предмет удалён'); }
    catch (error) { toast(error.message); }
    return;
  }
  if (name === 'save-product') {
    const card = button.closest('.admin-product');
    const costInput = card.querySelector('[name="cost_price"]').value;
    const payload = { brand: card.querySelector('[name="brand"]').value, flavor: card.querySelector('[name="flavor"]').value, price: Number(card.querySelector('[name="price"]').value), cost_price: costInput === "" ? null : Number(costInput), stock_qty: Number(card.querySelector('[name="stock_qty"]').value), category_id: Number(card.querySelector('[name="category_id"]').value), description: card.querySelector('[name="description"]').value, public_release_at: card.querySelector('[name="public_release_at"]').value || null, rank_release_dates: collectRankReleaseDates(card) };
    try { await api('/api/admin/products/' + id, { method: 'PUT', body: JSON.stringify(payload) }); await loadAdminTab('products'); render(); toast('Товар сохранён'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'delete-product-image') {
    try { await api('/api/admin/products/' + id + '/images/' + Number(button.dataset.index), { method: 'DELETE' }); await loadAdminTab('products'); render(); toast('Фотография удалена'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'toggle-product') {
    const product = state.adminProducts.find(p => p.id === id);
    if (!product) return;
    try { await api('/api/admin/products/' + id, { method: 'PUT', body: JSON.stringify({ in_stock: !product.in_stock }) }); await loadAdminTab('products'); render(); toast(product.in_stock ? 'Товар скрыт' : 'Товар возвращён'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'delete-product') {
    if (!confirm('Удалить товар? Если он уже встречается в заказах, он будет скрыт для сохранения истории.')) return;
    try { await api('/api/admin/products/' + id, { method: 'DELETE' }); await loadAdminTab('products'); render(); toast('Готово'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'change-order-status') {
    const nextStatus = button.dataset.status;
    if (!confirm('Изменить статус заказа №' + id + ' на «' + statusInfo(nextStatus)[1] + '»?')) return;
    try { await api('/api/admin/orders/' + id + '/status', { method: 'POST', body: JSON.stringify({ status: nextStatus }) }); await loadAdminTab('orders'); render(); toast('Статус заказа обновлён'); } catch (error) { toast(error.message); } return;
  }
  if (name === 'approve-order' || name === 'reject-order') {
    const accept = name === 'approve-order';
    if (!confirm((accept ? 'Подтвердить' : 'Отклонить') + ' заказ №' + id + '?')) return;
    try { await api('/api/admin/orders/' + id + '/' + (accept ? 'approve' : 'reject'), { method: 'POST' }); await loadAdminTab('orders'); render(); toast(accept ? 'Заказ подтверждён' : 'Заказ отклонён'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'ban-user' || name === 'unban-user') {
    const method = name === 'ban-user' ? 'ban' : 'unban';
    if (!confirm((method === 'ban' ? 'Заблокировать' : 'Разблокировать') + ' пользователя ' + id + '?')) return;
    try { await api('/api/admin/users/' + id + '/' + method, { method: 'POST' }); await loadAdminTab('users'); render(); toast('Готово'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'reset-user') {
    if (!confirm('Сбросить потрачено, реферальные счётчики и промокоды? История заказов сохранится.')) return;
    try { await api('/api/admin/users/' + id + '/reset', { method: 'POST' }); await loadAdminTab('users'); render(); toast('Статистика сброшена'); }
    catch (error) { toast(error.message); } return;
  }
  if (name === 'delete-promo') {
    if (!confirm('Удалить промокод ' + button.dataset.code + '?')) return;
    try { await api('/api/admin/promos/' + encodeURIComponent(button.dataset.code), { method: 'DELETE' }); await loadAdminTab('promos'); render(); toast('Промокод удалён'); }
    catch (error) { toast(error.message); }
  }
}

document.addEventListener('click', event => {
  if (event.target.matches('[data-gallery-backdrop]')) { document.getElementById('modal-root').innerHTML = ''; state.galleryProductId = 0; return; }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  event.preventDefault();
  action(button).catch(error => toast(error.message || 'Что-то пошло не так.'));
});
document.addEventListener('input', event => {
  const exclusiveForm = event.target.closest && event.target.closest('#exclusive-card-form');
  if (exclusiveForm) { updateExclusiveCardPreview(exclusiveForm); return; }
  if (event.target.id !== 'catalog-search') return;
  state.search = event.target.value;
  const cursor = state.search.length;
  renderProductGrid();
  const input = document.getElementById('catalog-search');
  if (input) { input.focus(); input.setSelectionRange(cursor, cursor); }
});
document.addEventListener('change', async event => {
  if(event.target.id==='customer-period'){state.customerPeriod=event.target.value;try{state.customerAnalytics=await api('/api/admin/analytics/customers?period='+encodeURIComponent(state.customerPeriod));render();}catch(e){toast(e.message);}}
  const exclusiveForm = event.target.closest && event.target.closest('#exclusive-card-form');
  if (exclusiveForm) updateExclusiveCardPreview(exclusiveForm);
  if (event.target.id === 'stats-period') { state.statsPeriod = event.target.value; try { await loadAdminTab("stats"); render(); } catch (error) { toast(error.message); } return; }
  if (event.target.name === 'delivery') { state.delivery = event.target.value; render(); return; }
  if (event.target.id === 'admin-product-images') {
    const hint = document.getElementById('admin-product-images-hint');
    if (hint) hint.textContent = event.target.files.length ? 'Выбрано фотографий: ' + event.target.files.length : 'Нажми, чтобы открыть галерею телефона';
    if (event.target.files.length > 5) { toast('Можно выбрать не больше 5 фотографий.'); event.target.value = ''; if (hint) hint.textContent = 'Нажми, чтобы открыть галерею телефона'; }
    return;
  }
  const cosmeticInput = event.target.closest('[data-club-cosmetic-image]');
  if (cosmeticInput && cosmeticInput.files && cosmeticInput.files[0]) {
    try { await uploadClubCosmeticImage(cosmeticInput.dataset.clubCosmeticImage, cosmeticInput.files[0]); await loadAdminTab('club'); render(); toast('Аватарка загружена'); }
    catch (error) { toast(error.message); cosmeticInput.value = ''; }
    return;
  }
  const input = event.target.closest('[data-product-images]');
  if (input && input.files && input.files.length) {
    try { await uploadProductImages(Number(input.dataset.productImages), input.files); await loadAdminTab('products'); render(); toast('Фотографии загружены'); }
    catch (error) { toast(error.message); input.value = ''; }
  }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  event.preventDefault();
  const data = new FormData(form);
  try {
    if(form.id==='mirror-create-form'){
      const token=String(data.get('token')||'').trim();
      const result=await api('/api/mirrors',{method:'POST',body:JSON.stringify({token})});
      form.reset();
      state.mirrorData=await api('/api/mirrors');
      render();
      toast(result.status === 'active' ? 'Зеркало @'+result.username+' подключено. Награда: '+Number(result.creation_reward || 0).toLocaleString('ru-RU')+' DCP.' : 'Бот @'+result.username+' сохранён, но webhook не активирован. Можно повторить подключение.');
    }
    else if(form.id==='mirror-settings-form'){
      const payload={enabled:String(data.get('enabled'))==='true',min_rank:String(data.get('min_rank')||'PREMIUM'),creation_reward:Number(data.get('creation_reward')||0),order_reward:Number(data.get('order_reward')||0)};
      await api('/api/admin/mirrors/settings',{method:'PUT',body:JSON.stringify(payload)});
      await loadAdminTab('mirrors');render();toast('Настройки DSS MIRRORS сохранены');
    }
    else if(form.id==='support-new-form'){const result=await api('/api/support/tickets',{method:'POST',body:JSON.stringify({subject:String(data.get('subject')||''),text:String(data.get('text')||'')})});state.supportTickets=await api('/api/support/tickets');render();toast(result.bot_username?'Обращение отправлено. Продолжи диалог в чате бота.':'Обращение создано. Бот скоро свяжется с тобой.');}
    else if(form.id==='dss-id-search-form'){const code=String(data.get('public_code')||'').trim().toUpperCase();if(!/^DSS-[A-Z0-9]{8}$/.test(code)){toast('Введи полный код в формате DSS-XXXXXXXX.');return;}state.publicDssProfile=null;render();const profile=await api('/api/id/'+encodeURIComponent(code));state.publicDssProfile=profile;render();toast('Участник найден');}
    else if (form.id === 'promo-form') {
      await api('/api/promo/apply', { method: 'POST', body: JSON.stringify({ code: String(data.get('code') || '') }) });
      await refreshCart(); render(); toast('Промокод применён');
    } else if (form.id === 'checkout-form') {
      const delivery = state.delivery;
      const payload = { delivery_type: delivery,
        delivery_name: delivery === 'cdek' ? String(data.get('delivery_name') || '').trim() : null,
        delivery_phone: delivery === 'cdek' ? String(data.get('delivery_phone') || '').trim() : null,
        delivery_address: delivery === 'cdek' ? String(data.get('delivery_address') || '').trim() : null };
      const order = await api('/api/checkout', { method: 'POST', body: JSON.stringify(payload) });
      await refreshCart(); await go('orders'); toast((order.order_number || ('№' + order.id)) + ' принят в обработку');
    } else if (form.id === 'review-form') {
      const reviewPayload = new FormData();
      reviewPayload.append('order_id', String(Number(form.dataset.orderId)));
      reviewPayload.append('rating', String(Number(data.get('rating'))));
      reviewPayload.append('text', String(data.get('text') || '').trim());
      const reviewPhoto = form.querySelector('[name="photo"]').files[0];
      if (reviewPhoto) reviewPayload.append('photo', reviewPhoto);
      await api('/api/review', { method: 'POST', body: reviewPayload });
      state.reviewOrder = 0; state.orders = await api('/api/orders'); render(); toast('Спасибо за отзыв!');
    } else if (form.id === 'admin-product-form') {
      const created = await api('/api/admin/products', { method: 'POST', body: JSON.stringify({ category_id: Number(data.get('category_id')), brand: String(data.get('brand') || '').trim(), flavor: String(data.get('flavor') || '').trim(), description: String(data.get('description') || '').trim(), price: Number(data.get('price')), cost_price: data.get('cost_price') === "" ? null : Number(data.get('cost_price')), stock_qty: Number(data.get('stock_qty')), public_release_at: String(data.get('public_release_at') || '') || null, rank_release_dates: collectRankReleaseDates(form) }) });
      const photos = form.querySelector('[name="images"]').files;
      if (photos.length) await uploadProductImages(created.id, photos);
      await loadAdminTab('products'); render(); toast('Товар добавлен');
    } else if (form.id === 'user-search') {
      state.adminQuery = String(data.get('q') || '').trim();
      state.adminUsers = await api('/api/admin/users' + (state.adminQuery ? '?q=' + encodeURIComponent(state.adminQuery) : ''));
      render();
    } else if (form.id === 'admin-promo-form') {
      const target = String(data.get('target') || 'all').split(':');
      const result = await api('/api/admin/promos', { method: 'POST', body: JSON.stringify({ code: String(data.get('code') || '').trim(), kind: String(data.get('kind')), amount: Number(data.get('amount')), owner_id: Number(data.get('owner_id')), max_uses: Number(data.get('max_uses')), target_type: target[0] === 'all' ? 'all' : target[0], target_id: target.length > 1 ? Number(target[1]) : null, min_order: Number(data.get('min_order') || 0), starts_at: String(data.get('starts_at') || '') || null, expires_at: String(data.get('expires_at') || '') || null }) });
      await loadAdminTab('promos'); render(); toast('Промокод создан: ' + result.code);
    } else if (form.id === 'club-config-form') {
      let config;
      try { config = JSON.parse(String(data.get('config_json') || '{}')); }
      catch (_e) { throw new Error('В конфигурации DSS CLUB ошибка JSON. Проверь запятые и скобки.'); }
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Настройки DSS CLUB сохранены');
    } else if (form.id === 'club-economy-form') {
      const config = state.adminClubConfig || {};
      const economy = config.economy || {};
      for (const key of ['order_dcp','first_order_dcp','referral_dcp','order_sp','referral_sp','daily_task_sp','weekly_task_sp','dcp_per_ruble','min_order','min_product_price']) economy[key] = Number(data.get(key));
      const parsePairs = value => String(value || '').split(',').map(x => x.trim()).filter(Boolean).map(x => {
        const pair = x.split(':').map(Number);
        if (pair.length !== 2 || pair.some(n => !Number.isFinite(n))) throw new Error('Проверь формат таблицы: число:число.');
        return pair;
      });
      economy.redemption_tiers = parsePairs(data.get('redemption_tiers'));
      economy.order_milestones = parsePairs(data.get('order_milestones'));
      economy.referral_milestones = parsePairs(data.get('referral_milestones'));
      config.economy = economy;
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Экономика DSS CLUB обновлена');
    } else if (form.id === 'club-level-form') {
      const config = state.adminClubConfig || {};
      config.levels = config.levels || [];
      const code = String(data.get('code') || '').trim().toUpperCase();
      if (config.levels.some(x => x.code === code)) throw new Error('Уровень с таким кодом уже существует.');
      config.levels.push({
        code, title: String(data.get('title') || '').trim(),
        orders: Number(data.get('orders')), points: Number(data.get('points')),
        referrals: Number(data.get('referrals')),
        perks: String(data.get('perks') || '').split('|').map(x => x.trim()).filter(Boolean)
      });
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Уровень добавлен');
    } else if (form.id === 'club-achievement-form') {
      const config = state.adminClubConfig || {};
      config.achievements = config.achievements || [];
      const key = String(data.get('key') || '').trim().toLowerCase();
      if (config.achievements.some(x => x.key === key)) throw new Error('Достижение с таким ключом уже существует.');
      config.achievements.push({
        key, title: String(data.get('title') || '').trim(),
        description: String(data.get('description') || '').trim(),
        icon: String(data.get('icon') || '🏆'),
        metric: String(data.get('metric') || 'orders'),
        target: Number(data.get('target')), reward: Number(data.get('reward')),
        reward_type: String(data.get('reward_type') || 'badge'), active: true
      });
      await api('/api/admin/club/config', { method: 'PUT', body: JSON.stringify(config) });
      await loadAdminTab('club'); render(); toast('Достижение создано');
    } else if (form.id === 'club-task-form') {
      const result = await api('/api/admin/club/tasks', { method: 'POST', body: JSON.stringify({
        key: String(data.get('key') || ''), title: String(data.get('title') || ''),
        description: String(data.get('description') || ''), period: String(data.get('period') || 'daily'),
        event_type: String(data.get('event_type') || 'orders'), target: Number(data.get('target')),
        reward: Number(data.get('reward')), active: true, min_level: String(data.get('min_level') || 'MEMBER'), secret: data.get('secret') === 'on'
      }) });
      await loadAdminTab('club'); render(); toast('Задание создано: ' + result.key);
    } else if (form.id === 'club-cosmetic-form') {
      const result = await api('/api/admin/club/cosmetics', { method: 'POST', body: JSON.stringify({
        key: String(data.get('key') || ''), title: String(data.get('title') || ''),
        kind: String(data.get('kind') || 'badge'), icon: String(data.get('icon') || '✦'),
        card_accent: String(data.get('card_accent') || '#c49aff'),
        card_primary: String(data.get('card_primary') || '#241333'), card_animation: String(data.get('card_animation') || 'pulse'),
        rarity: String(data.get('rarity') || 'common'), description: String(data.get('description') || ''), requirement_level: String(data.get('requirement_level') || 'MEMBER')
      }) });
      const cosmeticImage = form.querySelector('[name="cosmetic_image"]');
      if (cosmeticImage && cosmeticImage.files && cosmeticImage.files[0]) {
        await uploadClubCosmeticImage(result.key, cosmeticImage.files[0]);
      }
      await loadAdminTab('club'); render(); toast('Косметика создана: ' + result.key);
    } else if (form.id === 'exclusive-card-form') {
      const result = await api('/api/admin/club/cosmetics', { method: 'POST', body: JSON.stringify({
        key: String(data.get('key') || ''), title: String(data.get('title') || ''), description: String(data.get('description') || ''),
        kind: 'card', icon: String(data.get('icon') || '✦'), rarity: 'legendary',
        card_primary: String(data.get('card_primary_mode') === 'rainbow' ? 'rainbow' : data.get('card_primary')),
        card_secondary: String(data.get('card_secondary_mode') === 'rainbow' ? 'rainbow' : data.get('card_secondary')),
        card_accent: String(data.get('card_accent_mode') === 'rainbow' ? 'rainbow' : data.get('card_accent')),
        card_ornament: String(data.get('card_ornament_mode') === 'rainbow' ? 'rainbow' : data.get('card_ornament')),
        card_text: String(data.get('card_text_mode') === 'rainbow' ? 'rainbow' : data.get('card_text')),
        card_animation: String(data.get('card_animation') || 'pulse'), card_font: String(data.get('card_font') || 'orbitron'),
        max_supply: Number(data.get('max_supply') || 0), requirement_type: String(data.get('requirement_type') || 'none'),
        requirement_value: Number(data.get('requirement_value') || 0), requirement_level: String(data.get('requirement_level') || 'MEMBER')
      }) });
      await loadAdminTab('club'); render(); toast('Эксклюзивная карточка создана: ' + result.key);
    } else if (form.classList.contains('admin-referral-adjust-form')) {
      const userId = Number(form.dataset.userId);
      const result = await api('/api/admin/users/' + userId + '/referrals-adjustment', { method: 'POST', body: JSON.stringify({ amount: Number(data.get('amount')) }) });
      await loadAdminTab('users'); render(); toast('Клубное количество рефералов: ' + result.referrals_count);
    } else if (form.classList.contains('admin-order-adjust-form')) {
      const userId = Number(form.dataset.userId);
      const result = await api('/api/admin/users/' + userId + '/orders-adjustment', { method: 'POST', body: JSON.stringify({ amount: Number(data.get('amount')) }) });
      await loadAdminTab('users'); render(); toast('Клубное количество заказов: ' + result.orders_count);
    } else if (form.id === 'club-balance-form') {
      const result = await api('/api/admin/club/users/' + Number(data.get('user_id')) + '/balance', { method: 'POST', body: JSON.stringify({
        amount: Number(data.get('amount')), reason: String(data.get('reason') || '')
      }) });
      form.reset(); toast('Баланс обновлён: ' + result.balance + ' DCP');
    } else if (form.id === 'club-revoke-form') {
      await api('/api/admin/club/users/' + Number(data.get('user_id')) + '/cosmetics/' + encodeURIComponent(String(data.get('cosmetic_key') || '')), { method: 'DELETE' });
      form.reset(); toast('Косметика забрана у пользователя');
    } else if (form.id === 'club-grant-form') {
      await api('/api/admin/club/users/' + Number(data.get('user_id')) + '/cosmetics/' + encodeURIComponent(String(data.get('cosmetic_key') || '')), { method: 'POST' });
      form.reset(); toast('Косметика выдана пользователю');
    } else if (form.id === 'broadcast-form') {
      if (!confirm('Запустить рассылку всем доступным пользователям?')) return;
      await api('/api/admin/broadcast', { method: 'POST', body: JSON.stringify({ text: String(data.get('text') || '').trim() }) });
      form.reset(); toast('Рассылка поставлена в очередь');
    }
  } catch (error) { toast(error.message || 'Не удалось выполнить действие.'); }
});

async function init() {
  await waitForTelegram(4000);
  captureTelegram();
  setupTelegram();
  const publicCode = new URLSearchParams(location.search).get('dss_id');
  if (publicCode) {
    try {
      const publicData = await api('/api/id/' + encodeURIComponent(publicCode), {}, false);
      document.getElementById('topbar').innerHTML = '<div class="brand"><div class="logo">DSS</div><div><div class="brand-name">DEAD SMOKE STORE</div><div class="brand-sub">Открываем профиль в Telegram</div></div></div>';
      document.getElementById('bottomnav').hidden = true;
      const botLink = publicData.bot_username ? 'https://t.me/' + publicData.bot_username + '?start=dssid_' + encodeURIComponent(publicData.public_code) : '';
      content.innerHTML = '<div class="card"><b>DSS ID · ' + esc(publicData.public_code) + '</b><p class="item-sub">Публичные профили DSS открываются внутри Telegram-бота.</p>' + (botLink ? '<button class="primary full-button" id="open-dss-profile">Открыть в боте</button>' : '') + '</div>';
      const openButton = document.getElementById('open-dss-profile');
      if (openButton) openButton.onclick = () => { if (tg && tg.openTelegramLink) tg.openTelegramLink(botLink); else location.href = botLink; };
    } catch (error) {
      document.getElementById('bottomnav').hidden = true;
      content.innerHTML = '<div class="empty">Публичный DSS ID не найден или скрыт владельцем.</div>';
    }
    return;
  }
  if (!initData) {
    document.getElementById('topbar').innerHTML = '<div class="brand"><div class="logo">DSS</div><div><div class="brand-name">DEAD SMOKE STORE</div><div class="brand-sub">Telegram Mini App</div></div></div>';
    document.getElementById('bottomnav').hidden = true;
    content.innerHTML = '<section class="hero"><div class="eyebrow">НУЖЕН TELEGRAM</div><h1>Открой магазин<br>через бота</h1><p>Для входа нужны подтверждённые данные Telegram. Открой чат с ботом и нажми «Открыть магазин».</p></section><div class="card"><b>Почему так?</b><p class="item-sub">Обычный браузер не передаёт подписанные данные пользователя, необходимые для авторизации.</p></div>';
    return;
  }
  try {
    state.user = await api('/api/auth', { method: 'POST' }, false);
    if (state.user.is_banned) { render(); return; }
    await loadBase();
    render();
  } catch (error) {
    content.innerHTML = '<div class="empty"><div class="empty-emoji">⚠️</div><b>Не удалось открыть магазин</b><p>' + esc(error.message) + '</p><button class="primary" onclick="location.reload()">Повторить</button></div>';
  }
}
init();
})();