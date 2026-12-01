(() => {
  const cfg = window.SITE_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtPrice = (p) => (p == null || p === "" ? "Цена по запросу" : `${Number(p).toLocaleString("ru-RU")} ${cfg.currency}`);

  const tgLink = (text) =>
    `https://t.me/${cfg.telegram}` + (text ? `?text=${encodeURIComponent(text)}` : "");
  const productLink = (p) => `${location.origin}${location.pathname}?p=${encodeURIComponent(p.id)}`;
  const wantText = (p) =>
    `Здравствуйте! Хочу «${p.title}»` + (p.price != null ? ` за ${fmtPrice(p.price)}` : "") + `. Ещё в наличии?\n${productLink(p)}`;

  // Яндекс Метрика (включается, если в config.js указан metrikaId)
  const MID = Number(cfg.metrikaId) || 0;
  const ym = (...args) => { if (MID && window.ym) window.ym(MID, ...args); };
  if (MID) {
    (function (m, e, t, r, i, k, a) {
      m[i] = m[i] || function () { (m[i].a = m[i].a || []).push(arguments); };
      m[i].l = 1 * new Date();
      k = e.createElement(t); a = e.getElementsByTagName(t)[0]; k.async = 1; k.src = r; a.parentNode.insertBefore(k, a);
    })(window, document, "script", "https://mc.yandex.ru/metrika/tag.js", "ym");
    window.ym(MID, "init", { clickmap: true, trackLinks: true, accurateTrackBounce: true });
  }

  // Переключение темы
  const themeBtn = $("#themeToggle");
  const ICON_SUN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  const ICON_MOON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
  const paintThemeBtn = () => (themeBtn.innerHTML = document.documentElement.dataset.theme === "dark" ? ICON_SUN : ICON_MOON);
  themeBtn.onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) {}
    paintThemeBtn();
  };
  paintThemeBtn();

  // Статичные тексты из конфига
  document.querySelectorAll("[data-brand-top]").forEach((el) => (el.textContent = cfg.brandTop));
  document.querySelectorAll("[data-brand-bottom]").forEach((el) => (el.textContent = cfg.brandBottom));
  document.querySelectorAll("[data-brand-full]").forEach((el) => (el.textContent = `${cfg.brandTop} ${cfg.brandBottom}`));
  document.querySelectorAll("[data-brand-letter]").forEach((el) => (el.textContent = cfg.brandTop[0]));
  document.querySelectorAll("[data-tg]").forEach((a) => { a.href = tgLink(); a.target = "_blank"; a.rel = "noopener"; });
  $("#heroText").textContent = cfg.heroText;
  $("#aboutText").textContent = cfg.aboutText;
  $("#year").textContent = new Date().getFullYear();

  const photo = (src, alt, cls = "") =>
    src ? `<div class="ph ${cls}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy"></div>` : `<div class="ph ph--empty ${cls}"></div>`;

  let products = [];
  let filter = "Все";

  const card = (p, i) => `
    <article class="card ${p.sold ? "card--sold" : ""}" id="p-${esc(p.id)}">
      ${p.sold ? '<span class="badge">Продано</span>' : ""}
      <span class="card__num">${String(i + 1).padStart(2, "0")}</span>
      <div data-open="${esc(p.id)}">${photo(p.photos?.[0], p.title, "card__photo")}</div>
      <p class="card__cat">${esc(p.category)}</p>
      <div class="card__row">
        <div><p class="card__title">${esc(p.title)}</p><p class="card__price">${fmtPrice(p.price)}</p></div>
        ${p.sold ? '<span class="btn" aria-disabled="true">Продано</span>'
                 : `<a class="btn" data-want="${esc(p.id)}" href="${tgLink(wantText(p))}" target="_blank" rel="noopener">Хочу</a>`}
      </div>
    </article>`;

  function renderHero() {
    const pics = products.filter((p) => p.photos?.length).map((p) => p.photos[0]);
    $("#heroThumbs").innerHTML = [0, 1, 2].map((i) => photo(pics[i + 1] || pics[i], "")).join("");
    const hero = cfg.heroImage || pics[0];
    $("#heroImage").innerHTML = hero ? `<img src="${esc(hero)}" alt="">` : "";
    $("#aboutImage").outerHTML = `<div class="about__img" id="aboutImage">${photo(cfg.aboutImage || pics[4] || pics[1], "").replace('class="ph', 'style="height:100%" class="ph')}</div>`;
  }

  function renderNew() {
    const fresh = products.filter((p) => !p.sold).slice(0, 8);
    $("#newSlider").innerHTML = fresh.length ? fresh.map(card).join("") : '<p class="empty">Скоро здесь появятся новые работы</p>';
  }

  function renderCatalog() {
    const present = new Set(products.map((p) => p.category));
    const cats = ["Все", ...cfg.categories.filter((c) => present.has(c)), ...[...present].filter((c) => !cfg.categories.includes(c))];
    $("#chips").innerHTML = cats.length > 2
      ? cats.map((c) => `<button class="chip ${c === filter ? "is-active" : ""}" data-chip="${esc(c)}">${esc(c)}</button>`).join("")
      : "";
    const list = products
      .filter((p) => filter === "Все" || p.category === filter)
      .sort((a, b) => (a.sold === b.sold ? 0 : a.sold ? 1 : -1));
    $("#grid").innerHTML = list.length ? list.map(card).join("") : '<p class="empty">Пока пусто — загляните чуть позже</p>';
  }

  // Модалка с фотографиями
  const modal = $("#modal");
  function openProduct(id) {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    const pics = p.photos || [];
    const show = (i) => {
      $("#modalImg").src = pics[i] || "";
      $("#modalImg").alt = p.title;
      [...$("#modalThumbs").children].forEach((b, j) => b.classList.toggle("is-active", i === j));
    };
    $("#modalThumbs").innerHTML = pics.length > 1 ? pics.map((s, i) => `<button data-i="${i}"><img src="${esc(s)}" alt=""></button>`).join("") : "";
    $("#modalThumbs").onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) show(+b.dataset.i); };
    $("#modalCat").textContent = p.category || "";
    $("#modalTitle").textContent = p.title;
    $("#modalPrice").textContent = p.sold ? "Продано" : fmtPrice(p.price);
    $("#modalDesc").textContent = p.description || "";
    const btn = $("#modalBtn");
    btn.href = tgLink(p.sold ? `Здравствуйте! Видел(а) у вас «${p.title}». Можно сделать похожее?` : wantText(p));
    btn.textContent = p.sold ? "Хочу похожее" : "Хочу";
    btn.dataset.want = p.id;
    $("#modalShare").onclick = () => share(p);
    show(0);
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    history.replaceState(null, "", `?p=${encodeURIComponent(p.id)}`);
    ym("hit", productLink(p), { title: p.title });
  }
  const closeModal = () => {
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = "";
    history.replaceState(null, "", location.pathname);
  };

  async function share(p) {
    const url = productLink(p);
    try {
      if (navigator.share) return await navigator.share({ title: p.title, url });
      await navigator.clipboard.writeText(url);
      $("#modalShare").textContent = "Ссылка скопирована ✓";
      setTimeout(() => ($("#modalShare").textContent = "Поделиться"), 2000);
    } catch (e) { /* пользователь закрыл окно «Поделиться» */ }
  }

  document.addEventListener("click", (e) => {
    const open = e.target.closest("[data-open]");
    if (open) return openProduct(open.dataset.open);
    const chip = e.target.closest("[data-chip]");
    if (chip) { filter = chip.dataset.chip; renderCatalog(); }
    if (e.target.closest("[data-close]")) closeModal();
    const want = e.target.closest("[data-want]");
    if (want) {
      const p = products.find((x) => x.id === want.dataset.want);
      ym("reachGoal", "want", { title: p?.title });
    }
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && closeModal());

  const slider = $("#newSlider");
  const step = () => (slider.firstElementChild?.offsetWidth || 300) + 32;
  $("#prevBtn").onclick = () => slider.scrollBy({ left: -step(), behavior: "smooth" });
  $("#nextBtn").onclick = () => slider.scrollBy({ left: step(), behavior: "smooth" });

  fetch("api/products", { cache: "no-store" })
    .then((r) => r.json())
    .then((data) => {
      products = (data.products || data).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      renderHero(); renderNew(); renderCatalog();
      const fromLink = new URLSearchParams(location.search).get("p") || (location.hash.match(/^#p-(.+)/) || [])[1];
      if (fromLink) openProduct(fromLink);
    })
    .catch(() => { renderHero(); renderNew(); renderCatalog(); });
})();
