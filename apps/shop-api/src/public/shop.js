const $ = selector => document.querySelector(selector);
const modal = $('dialog');
const panel = $('#panel');
const query = $('#query');
const category = $('#category');
const sort = $('#sort');
const money = cents => '$' + (cents / 100).toFixed(2);
const escapeText = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
let user, version, page = 1, request = 0;

function session(person) {
  user = person;
  $('#account').textContent = user ? 'Account' : 'Sign in';
  if (!user) $('#bag').textContent = 'Bag (0)';
}

async function api(path, method = 'GET', data) {
  const start = performance.now();
  const login = path === '/auth/login';
  const output = $(login ? '#loginTime' : '#requestTime');
  const label = method + ' ' + path.split('?')[0];
  const response = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const result = await response.json();
  if (path !== '/auth/me') {
    output.textContent = label + ' / ' + response.status + ' / ' + Math.round(performance.now() - start) + ' ms';
  }
  if (path === '/auth/logout') $('#loginTime').textContent = '';
  if (response.status === 401 && path !== '/auth/login') {
    session(null);
    if (path === '/auth/me') return {};
    auth();
  }
  if (!response.ok) throw Error(result.error || 'Please try again.');
  return result;
}

function report(error) {
  $(modal.open ? 'dialog p[role=alert]' : '#error').textContent = error.message;
}

function show(title, content) {
  panel.innerHTML = `<h2>${title}</h2>${content}`;
  $('dialog p[role=alert]').textContent = '';
  modal.showModal();
}

function action(selector, handler, event = 'click') {
  $(selector).addEventListener(event, async e => {
    e.preventDefault();
    const target = e.currentTarget;
    const button = e.submitter || target;
    if (button.matches('button')) button.disabled = true;
    $('#error').textContent = $('dialog p[role=alert]').textContent = '';
    try {
      await handler(target);
    } catch (error) {
      if (button.textContent === 'Signing in...') button.textContent = 'Sign in';
      report(error);
    } finally {
      if (button.matches('button')) button.disabled = false;
    }
  });
}

// Local illustrations for the five categories in the demo catalog.
const shapes = {
  tees: 'M78 29L49 41 25 80 52 94 61 78V158H139V78L148 94 175 80 151 41 122 29Q100 60 78 29Z',
  hoodies: 'M72 48Q66 9 100 9T128 48L151 58 176 145 151 152 137 101V163H63V101L49 152 24 145 49 58Z M80 43Q100 18 120 43L100 58Z M78 117H122L130 142H70Z',
  totes: 'M74 59V42A26 26 0 0 1 126 42V59H156L149 161H51L44 59Z M82 59H118V42A18 18 0 0 0 82 42Z',
  caps: 'M36 106Q36 37 99 37Q152 37 155 105L185 128Q148 145 102 119L36 114Z',
  stickers: 'M100 18L117 42 146 34 149 63 178 77 159 101 168 132 136 132 119 161 95 144 66 157 57 126 26 118 39 89 24 62 58 58 68 29Z'
};

function art(item) {
  const [bg, ink] = [['#f5dfd5','#a2391e'],['#e3dfef','#4435ac'],['#dae7dc','#165343'],['#e5e5e5','#24252d']][item.id % 4];
  return `<svg viewBox="0 0 200 180" aria-hidden="true" style="background:${bg}">
    <path fill="${ink}" fill-rule="evenodd" d="${shapes[item.category]}"/>
    <text x="100" y="91" text-anchor="middle" fill="white" font-size="13" font-weight="900">◎ ORBIT</text></svg>`;
}

async function catalog(nextPage = 1) {
  const id = ++request;
  const q = query.value.trim();
  category.disabled = sort.disabled = Boolean(q);
  const params = new URLSearchParams({ category: category.value, sort: sort.value, page: nextPage });
  const { items } = await api(q ? '/search?q=' + encodeURIComponent(q) : '/products?' + params);
  if (id !== request) return;
  page = nextPage;
  $('#catalog').innerHTML = items.map(item => `<article>${art(item)}
    <small>${escapeText(item.category)}</small><b>${escapeText(item.name)}</b>
    <span>${money(item.price_cents)}</span>
    <button id="view${item.id}">View item</button></article>`).join('') || 'No products found.';
  for (const item of items) action('#view' + item.id, () => product(item.id));
  $('#page').textContent = q ? 'Search results' : 'Page ' + page;
  $('#prev').hidden = page === 1;
  $('#next').hidden = Boolean(q) || items.length < 24;
}

async function product(id) {
  const { item } = await api('/products/' + id);
  const sized = ['tees', 'hoodies'].includes(item.category);
  show(escapeText(item.name), `${art(item)}<p>${escapeText(item.description)}</p>
    <div class="row"><b>${money(item.price_cents)}</b>
    ${sized ? '<select aria-label="Size" id="size"><option>S</option><option selected>M</option><option>L</option><option>XL</option></select>' : ''}
    <button class="dark" id="add" ${item.stock ? '' : 'disabled'}>${item.stock ? 'Add to bag' : 'Sold out'}</button></div>`);
  action('#add', () => {
    const size = $('#size')?.value || 'One size';
    return signedIn(async () => {
      await api('/cart/items', 'POST', { productId: id, size });
      await bag();
    });
  });
}

function signedIn(callback) {
  return user ? callback() : auth(callback);
}

function auth(after = () => modal.close(), register = false) {
  const title = register ? 'Create account' : 'Sign in';
  show(title, `<form><input name="email" type="email" placeholder="Email" required>
    <input name="password" type="password" placeholder="Password (6+ characters)" minlength="6" required>
    <button class="dark">${title}</button></form>
    <p><button id="toggle">${register ? 'Sign in instead' : 'Create account'}</button></p>`);
  action('#toggle', () => auth(after, !register));
  action('form', async form => {
    if (!register) form.querySelector('button').textContent = 'Signing in...';
    const result = await api(register ? '/auth/register' : '/auth/login', 'POST', Object.fromEntries(new FormData(form)));
    session(result.user);
    await cart();
    await after();
  }, 'submit');
}

async function cart() {
  const data = await api('/cart');
  $('#bag').textContent = `Bag (${data.items.reduce((n, line) => n + line.qty, 0)})`;
  return data;
}

async function bag() {
  const data = await cart();
  if (!data.items.length) return show('Your bag', 'Your bag is empty.');
  show('Your bag', data.items.map(line => `<hr><b>${escapeText(line.name)}</b>
    <div class="row">${escapeText(line.size)} · ${money(line.price_cents)} each
    <input aria-label="Quantity" id="qty${line.id}" type="number" min="1" max="50" value="${line.qty}">
    <button id="remove${line.id}">Remove</button></div>`).join('') + `
    <form><input name="code" placeholder="Promo code" required><button>Apply code</button></form>
    <p>Subtotal ${money(data.subtotalCents)}</p>
    ${data.promoCode ? `<p>${escapeText(data.promoCode)} −${money(data.discountCents)}</p>` : ''}
    <button id="checkout" class="dark">Place order · ${money(data.totalCents)}</button>`);
  for (const line of data.items) {
    const path = '/cart/items/' + line.id;
    action('#qty' + line.id, async input => {
      if (!input.value || !input.reportValidity()) return input.value = line.qty;
      await api(path, 'PATCH', { qty: Number(input.value) });
      await bag();
    }, 'change');
    action('#remove' + line.id, async () => {
      await api(path, 'DELETE');
      await bag();
    });
  }
  action('form', async form => {
    await api('/cart/promo', 'POST', { code: form.elements.code.value });
    await bag();
  }, 'submit');
  action('#checkout', () => purchase('/checkout'));
}

async function purchase(path) {
  const { order } = await api(path, 'POST');
  show('Order confirmed', `Order #${order.id} · ${money(order.total_cents)}`);
  await Promise.all([cart(), drops(), catalog(page)]);
}

async function drops() {
  if (version !== 'v2') return;
  const { drops } = await api('/drops/current');
  const active = drops.filter(d => Date.parse(d.starts_at) <= Date.now());
  $('#drops').innerHTML = active.map(d => `<button class="dark" id="drop${d.id}">
    Limited drop · ${escapeText(d.name)}</button>`).join(' ');
  for (const d of active) action('#drop' + d.id, () => {
    const left = Math.min(d.stock, d.qty_available);
    show(escapeText(d.name), `<p>Limited drop · ${left} left</p>
      <button id="buy" class="dark" ${left > 0 ? '' : 'disabled'}>Buy now · ${money(d.price_cents)}</button>`);
    action('#buy', () => signedIn(() => purchase('/drops/' + d.id + '/purchase')));
  });
}

async function account() {
  const { items } = await api('/orders');
  show('Account', `<p>${escapeText(user.email)}</p><button id="logout">Sign out</button>
    <h3>Orders</h3>` + (items.map(o => `<div class="row">#${o.id} · ${escapeText(o.status)}
      <b>${money(o.total_cents)}</b></div>`).join('') || 'No orders yet.'));
  action('#logout', async () => {
    await api('/auth/logout', 'POST');
    session(null);
    modal.close();
  });
}

action('#close', () => modal.close());
action('#account', () => signedIn(account));
action('#bag', () => signedIn(bag));
action('#prev', () => catalog(page - 1));
action('#next', () => catalog(page + 1));
action('#category', () => catalog(), 'change');
action('#sort', () => catalog(), 'change');
let timer;
query.oninput = () => {
  clearTimeout(timer);
  timer = setTimeout(() => catalog().catch(report), 250);
};

async function start() {
  ({ version } = await api('/version'));
  document.body.className = version;
  $('#edition').textContent += ' / ' + version;
  const other = new URL('/', location.href);
  other.port = version === 'v1' ? 3002 : 3001;
  $('#switch').href = other;
  $('#switch').textContent = version === 'v1' ? 'Try v2 ↗' : 'Try v1 ↗';
  session((await api('/auth/me')).user);
  await Promise.all([catalog(), drops(), user && cart()]);
}

start().catch(report);
