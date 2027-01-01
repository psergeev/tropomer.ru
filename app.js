"use strict";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const city = [59.95, 30.27];
const draftVersion = 4;
const example = [[60.009479, 30.217289], [60.007585, 30.209329], [60.011909, 30.192278]];
const state = {
  points: [], history: [], future: [], route: null, request: null, touchedMap: false,
  segments: new Map(), profiles: new Map(), elevations: new Map(), pending: new Map(),
  savedRoutes: [], savedId: null, prefetch: null, speed: 4, revision: 0, saveId: 0,
  view: null, viewReady: false, viewTimer: 0, saveTimer: 0, routeToken: 0,
  arrowToken: 0, chartFrame: 0, labelFrame: 0, pointsToken: 0, resizeFrame: 0,
  routeCanvas: null, officialCanvas: null, officialLayer: null, officialLabels: null,
  officialLoading: false, officialLoaded: false, savedCanvas: null, savedLayer: null,
  savedHighlightCanvas: null, savedHighlightLayer: null, savedToken: 0,
  pendingDelete: null
};

/** Отдаёт очередь браузеру без долгой блокировки */
function nextTask() {
  if (typeof globalThis.scheduler?.yield === "function") return globalThis.scheduler.yield();
  return new Promise(resolve => setTimeout(resolve, 0));
}

if (typeof L === "undefined") showStatus(t("noMap"), true);
else start();

/** Запускает карту и восстанавливает последний маршрут */
async function start() {
  const map = L.map(ui.map, {zoomControl: false, doubleClickZoom: false, worldCopyJump: true}).setView(city, 12);
  state.map = map;
  state.routeCanvas = L.canvas({padding: 0.5});
  for (const [name, zIndex] of [["officialRoutes", 350], ["officialLabels", 360], ["savedRoutes", 370], ["savedHighlight", 450]]) {
    const pane = map.createPane(name);
    pane.style.zIndex = String(zIndex);
    pane.style.pointerEvents = "none";
  }
  state.officialCanvas = L.canvas({pane: "officialRoutes", padding: 0.5});
  state.officialLayer = L.layerGroup().addTo(map);
  state.officialLabels = L.layerGroup().addTo(map);
  state.savedCanvas = L.canvas({pane: "savedRoutes", padding: 0.5});
  state.savedLayer = L.layerGroup().addTo(map);
  state.savedHighlightCanvas = L.canvas({pane: "savedHighlight", padding: 0.5});
  state.savedHighlightLayer = L.layerGroup().addTo(map);
  map.attributionControl.setPrefix(false);
  const credits = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const standard = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: credits + ' · <a href="https://www.openstreetmap.org/fixthemap">' + t("issue") + '</a>'
  });
  const topo = L.tileLayer("https://tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 17, maxZoom: 19, zIndex: 2,
    attribution: credits + ' · SRTM · © <a href="https://opentopomap.org/about">OpenTopoMap CC BY-SA</a>'
  });
  const trails = L.tileLayer("https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png", {
    maxNativeZoom: 16, maxZoom: 19, opacity: .7, zIndex: 3,
    attribution: '© <a href="https://hiking.waymarkedtrails.org/help/legal">Waymarked Trails CC BY-SA 3.0</a>'
  });
  const hiking = L.layerGroup([topo, trails]);
  const paths = L.layerGroup();
  const osmTrails = L.layerGroup();
  const layers = {paths: L.layerGroup([standard, paths]), osm: L.layerGroup([standard, osmTrails]), hike: hiking};
  let activeLayer;
  const trailsLoaded = {paths: false, osm: false};
  const useLayer = value => {
    activeLayer?.remove();
    activeLayer = layers[value];
    activeLayer.addTo(map);
    ui.map.classList.toggle("paths", value === "paths");
    if ((value === "paths" || value === "osm") && !trailsLoaded[value]) {
      trailsLoaded[value] = true;
      addTrails(value === "paths" ? paths : osmTrails, value === "paths");
    }
  };
  ui.layer.onchange = () => {
    useLayer(ui.layer.value);
    if (state.db) scheduleSave();
  };
  ui.layer.onchange();
  state.setLayer = value => {
    if (!layers[value]) return;
    ui.layer.value = value;
    useLayer(value);
  };
  L.control.scale({imperial: false}).addTo(map);
  state.markers = L.layerGroup().addTo(map);
  state.line = L.layerGroup().addTo(map);
  state.labels = L.layerGroup().addTo(map);
  state.arrows = L.layerGroup().addTo(map);
  ui.minutes.onchange = ui.interval.onchange = () => { scheduleLabels(); scheduleSave(); };
  map.on("zoomend", scheduleLabels);
  map.on("moveend", drawArrows);
  const rememberView = () => {
    if (!state.viewReady) return;
    const center = map.getCenter().wrap();
    state.view = {lat: center.lat, lng: center.lng, zoom: map.getZoom()};
  };
  map.on("move zoom", rememberView);
  map.on("moveend zoomend", () => {
    rememberView();
    clearTimeout(state.viewTimer);
    state.viewTimer = setTimeout(saveView, 120);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    if (state.view) saveView();
    flushSave();
  });
  window.addEventListener("pagehide", () => {
    if (state.view) saveView();
    flushSave();
  });
  ui.profile.addEventListener("toggle", () => {
    if (state.route) drawRoute();
  });
  state.location = L.layerGroup().addTo(map);
  map.on("click", event => addClickedPoint(event.latlng.wrap()));
  ui.map.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !state.points.length) return;
    if (event.target.closest(".leaflet-marker-icon, .leaflet-control")) return;
    prefetchPoint(map.mouseEventToLatLng(event).wrap());
  });
  map.on("dragstart zoomstart", () => {
    cancelPrefetch();
    state.touchedMap = true;
    state.fitPending = false;
  });
  ui["add-center"].onclick = () => addClickedPoint(map.getCenter().wrap());
  ui["zoom-in"].onclick = () => map.zoomIn();
  ui["zoom-out"].onclick = () => map.zoomOut();
  ui.locate.onclick = () => locate(true);
  ui.fit.onclick = fitRoute;
  ui.undo.onclick = () => step(state.history, state.future);
  ui.redo.onclick = () => step(state.future, state.history);
  ui.reverse.onclick = () => changePoints([...state.points].reverse());
  ui.loop.onclick = () => addPoint(state.points[0]);
  ui.save.onclick = () => saveRoute();
  ui.finish.onclick = () => finishRoute();
  ui.clear.onclick = () => clearRoute();
  ui["confirm-cancel"].onclick = () => {
    state.pendingDelete = null;
    ui["confirm-delete"].close();
  };
  ui["confirm-yes"].onclick = () => {
    const savedId = state.pendingDelete;
    state.pendingDelete = null;
    ui["confirm-delete"].close();
    if (savedId) deleteSavedRoute(savedId);
  };
  ui["confirm-delete"].addEventListener("cancel", () => {
    state.pendingDelete = null;
  });
  ui.export.onclick = download;
  ui.retry.onclick = () => {
    ui.retry.hidden = true;
    if (state.route) loadHeights(state.request.signal);
    else changePoints(state.points, false);
  };
  ui.speed.oninput = () => {
    if (!ui.speed.validity.valid) return;
    state.speed = ui.speed.valueAsNumber;
    showRoute();
    scheduleLabels();
    scheduleSave();
  };
  ui.speed.onblur = () => { ui.speed.value = state.speed; };
  ui.collapse.onclick = () => {
    ui.body.hidden = !ui.body.hidden;
    ui.collapse.setAttribute("aria-expanded", String(!ui.body.hidden));
  };
  document.addEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.target.matches("input,select,textarea")) return;
    if (!["KeyZ", "KeyY"].includes(event.code)) return;
    event.preventDefault();
    if (event.shiftKey || event.code === "KeyY") ui.redo.click();
    else ui.undo.click();
  });
  new ResizeObserver(scheduleChart).observe(ui.chart.parentElement);
  new ResizeObserver(() => {
    if (state.resizeFrame) return;
    state.resizeFrame = requestAnimationFrame(() => {
      state.resizeFrame = 0;
      map.invalidateSize({pan: false});
    });
  }).observe(ui.map);
  const updateOfficialLabels = () => ui.map.classList.toggle("hide-official-labels", map.getZoom() < 11);
  map.on("zoomend", updateOfficialLabels);
  updateOfficialLabels();
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => loadOfficialRoutes(), {timeout: 1200});
  else setTimeout(loadOfficialRoutes, 150);
  showStatus(t("first"));
  let savedView = null;
  let viewApplied = false;
  try {
    const stored = await openDraft();
    const saved = stored.draft;
    if (stored.view && Number.isFinite(stored.view.lat) && Number.isFinite(stored.view.lng) &&
      Number.isFinite(stored.view.zoom)) savedView = stored.view;
    state.savedRoutes = await readSavedRoutes();
    renderSavedRoutes();
    drawSavedRoutes();
    if (state.revision) {
      state.viewReady = true;
      rememberView();
      save();
      saveView();
      return;
    }
    if (saved) {
      state.speed = saved.speed;
      ui.speed.value = state.speed;
      state.savedId = saved.savedId || null;
      renderSavedRoutes();
      const restore = list => list.map(point => L.latLng(point));
      const points = restore(saved.points || []);
      state.history = (saved.history || []).map(restore);
      state.future = (saved.future || []).map(restore);
      const current = saved.version === draftVersion;
      state.segments = current ? saved.segments || new Map() : new Map();
      state.profiles = current ? saved.profiles || new Map() : new Map();
      state.elevations = current ? saved.elevations || new Map() : new Map();
      const restored = current && saved.route?.key && routeMatches(saved.route, points) ? saved.route : null;
      if (saved.interval) ui.interval.value = saved.interval;
      if (saved.minutes) ui.minutes.value = saved.minutes;
      if (saved.layer && saved.layer !== ui.layer.value) state.setLayer(saved.layer);
      if (savedView) {
        state.view = savedView;
        map.setView([savedView.lat, savedView.lng], savedView.zoom, {animate: false});
        viewApplied = true;
      }
      changePoints(points, false, restored);
      if (!savedView) fitRoute();
      state.fitPending = !savedView && !state.route?.profile;
      if (points.length) {
        state.viewReady = true;
        return;
      }
      state.touchedMap = Boolean(savedView);
    }
  } catch {
    ui.storage.textContent = t("unsaved");
    ui.storage.className = "error";
  }
  if (savedView && !viewApplied) {
    state.view = savedView;
    map.setView([savedView.lat, savedView.lng], savedView.zoom, {animate: false});
    state.touchedMap = true;
  }
  state.viewReady = true;
  if (new URLSearchParams(location.search).has("example")) {
    loadExample();
    return;
  }
  if (!state.touchedMap) locate(false);
}

/** Экранирует текст для html метки */
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

/** Загружает постоянный слой официальных маршрутов Ленинградской области */
async function loadOfficialRoutes() {
  if (state.officialLoading || state.officialLoaded || !state.map) return;
  state.officialLoading = true;
  try {
    const data = await getJson("routes-leningrad.json?v=2", null, 15000);
    const routes = Array.isArray(data?.routes) ? data.routes : [];
    let index = 0;
    while (index < routes.length) {
      const deadline = performance.now() + 4;
      while (index < routes.length && performance.now() < deadline) {
        const route = routes[index++];
        const color = route.color || "#8b5fbf";
        for (const path of route.paths || []) {
          L.polyline(path, {
            renderer: state.officialCanvas, color, weight: 2.4, opacity: .88,
            dashArray: "2 5", lineCap: "round", lineJoin: "round", interactive: false
          }).addTo(state.officialLayer);
        }
        for (const point of route.labels || []) {
          const icon = L.divIcon({
            className: "official-route-label",
            html: `<span style="--route-color:${color}">${escapeHtml(route.name)}</span>`,
            iconSize: [1, 1], iconAnchor: [0, 0]
          });
          L.marker(point, {
            icon, interactive: false, keyboard: false, pane: "officialLabels", zIndexOffset: -3000
          }).addTo(state.officialLabels);
        }
      }
      if (index < routes.length) await nextTask();
    }
  } catch {
    // Без слоя официальных маршрутов карта и редактор работают как обычно
  } finally {
    state.officialLoading = false;
    state.officialLoaded = true;
  }
}

/** Выделяет дорожки из открытых данных поверх одной подложки */
async function addTrails(group, strong = false) {
  try {
    const source = await getJson("https://tiles.openfreemap.org/planet");
    const styles = Object.fromEntries(source.vector_layers.map(layer => [layer.id, []]));
    styles.transportation = tags => {
      if (!["path", "track"].includes(tags.class) || tags.access === "no" || tags.access === "private") return [];
      return [{
        color: strong ? "#b45242" : "#6b5b4a",
        weight: strong ? 2.4 : 1.3,
        opacity: strong ? .9 : .68,
        dashArray: strong ? "4 5" : "2 5"
      }];
    };
    const grid = L.vectorGrid.protobuf(source.tiles[0], {
      minZoom: 13, maxNativeZoom: source.maxzoom, maxZoom: 19, zIndex: 2,
      vectorTileLayerStyles: styles,
      attribution: '<a href="https://openfreemap.org/">OpenFreeMap</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a>'
    });
    // При сбое отдельного тайла оставляем базовую карту доступной
    const readTile = grid._getVectorTilePromise.bind(grid);
    grid._getVectorTilePromise = coords => readTile(coords).catch(() => ({layers: {}}));
    grid.addTo(group);
  } catch {
    if (ui.layer.value === "paths") showStatus(t("noPaths"), true);
  }
}

/** Открывает базу браузера и читает черновик и вид карты */
function openDraft() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tropomer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("routes");
    request.onerror = reject;
    request.onsuccess = () => {
      state.db = request.result;
      const store = state.db.transaction("routes").objectStore("routes");
      const draft = store.get("current");
      const view = store.get("view");
      const result = {draft: null, view: null};
      let count = 0;
      const done = () => {
        if (++count === 2) resolve(result);
      };
      draft.onsuccess = () => { result.draft = draft.result; done(); };
      view.onsuccess = () => { result.view = view.result; done(); };
      draft.onerror = reject;
      view.onerror = reject;
    };
  });
}

/** Сохраняет положение и масштаб карты */
function saveView() {
  if (!state.db || !state.view) return;
  try {
    state.db.transaction("routes", "readwrite").objectStore("routes").put(state.view, "view");
  } catch {}
}

/** Упрощает трек для тонкой линии сохранённого маршрута */
function outlineFromTrack(track) {
  if (!Array.isArray(track) || track.length < 2) return [];
  if (track.length <= 2) return track.map(([lon, lat]) => [Number(lat.toFixed(5)), Number(lon.toFixed(5))]);
  const lat0 = track.reduce((sum, point) => sum + point[1], 0) / track.length;
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180);
  const xy = track.map(([lon, lat]) => [lon * kx, lat * 111320]);
  const keep = new Uint8Array(track.length);
  keep[0] = keep[track.length - 1] = 1;
  const stack = [[0, track.length - 1]];
  const tolerance = 8;
  while (stack.length) {
    const [first, last] = stack.pop();
    const [ax, ay] = xy[first];
    const [bx, by] = xy[last];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy || 1;
    let best = -1;
    let bestDist = tolerance * tolerance;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = xy[i];
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      const distSq = (px - (ax + dx * t)) ** 2 + (py - (ay + dy * t)) ** 2;
      if (distSq > bestDist) {
        bestDist = distSq;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([first, best], [best, last]);
    }
  }
  const outline = [];
  for (let i = 0; i < track.length; i++) {
    if (keep[i]) outline.push([Number(track[i][1].toFixed(5)), Number(track[i][0].toFixed(5))]);
  }
  return outline;
}

const savedColors = ["#3e6a8a", "#9a4f97", "#c56a2f", "#248f7a", "#c24252", "#7e8f2f", "#6b55a8", "#a85c3a"];

/** Выбирает цвет для нового сохранённого маршрута */
function pickSavedColor(items) {
  const used = new Set(items.map(item => item.color).filter(Boolean));
  return savedColors.find(color => !used.has(color)) || savedColors[items.length % savedColors.length];
}

/** Даёт разным сохранённым маршрутам разные цвета */
function ensureSavedColors(items) {
  const used = new Set();
  let changed = false;
  for (const item of items) {
    if (!item) continue;
    if (!item.color || used.has(item.color)) {
      item.color = savedColors.find(color => !used.has(color)) || savedColors[used.size % savedColors.length];
      changed = true;
    }
    used.add(item.color);
  }
  return changed;
}

/** Короткая запись для списка сохранённых маршрутов */
function savedSummary(record) {
  return {
    savedId: record.savedId,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    speed: record.speed,
    meters: Number(record.route?.meters) || 0,
    color: record.color || null,
    path: Array.isArray(record.path) ? record.path : outlineFromTrack(record.route?.track)
  };
}

/** Подсвечивает сохранённый маршрут на карте при наведении на строку */
function highlightSavedRoute(savedId) {
  state.savedHighlightLayer?.clearLayers();
  const route = state.savedRoutes.find(item => item.savedId === savedId);
  if (!route?.path?.length || !state.savedHighlightCanvas) return;
  const style = {renderer: state.savedHighlightCanvas, interactive: false, lineCap: "round", lineJoin: "round"};
  L.polyline(route.path, {...style, color: "#fffdf2", weight: 6.5, opacity: .9}).addTo(state.savedHighlightLayer);
  L.polyline(route.path, {...style, color: route.color || savedColors[0], weight: 3.8, opacity: 1}).addTo(state.savedHighlightLayer);
}

/** Убирает подсветку сохранённого маршрута */
function clearSavedHighlight() {
  state.savedHighlightLayer?.clearLayers();
}

/** Рисует сохранённые маршруты простыми линиями без подписей и маркеров */
function drawSavedRoutes() {
  const token = ++state.savedToken;
  state.savedLayer?.clearLayers();
  state.savedHighlightLayer?.clearLayers();
  const routes = state.savedRoutes.filter(item => Array.isArray(item.path) && item.path.length >= 2);
  if (!routes.length || !state.savedCanvas) return;
  const draw = async () => {
    for (let i = 0; i < routes.length; i++) {
      if (token !== state.savedToken) return;
      L.polyline(routes[i].path, {
        renderer: state.savedCanvas, color: routes[i].color || savedColors[0], weight: 3, opacity: .78,
        interactive: false, lineCap: "round", lineJoin: "round"
      }).addTo(state.savedLayer);
      if ((i + 1) % 20 === 0) await nextTask();
    }
  };
  draw();
}

/** Читает только лёгкий список сохранённых маршрутов */
function readSavedRoutes() {
  return new Promise((resolve, reject) => {
    const store = state.db.transaction("routes").objectStore("routes");
    const list = store.get("saved-list");
    list.onerror = () => reject(list.error);
    list.onsuccess = () => {
      const existing = Array.isArray(list.result?.items) ? list.result.items : null;
      if (existing && existing.every(item => !item || Array.isArray(item.path))) {
        const items = [...existing].sort((a, b) => b.updatedAt - a.updatedAt);
        if (ensureSavedColors(items)) {
          try {
            state.db.transaction("routes", "readwrite").objectStore("routes").put({items}, "saved-list");
          } catch {}
        }
        resolve(items);
        return;
      }
      const all = state.db.transaction("routes").objectStore("routes").getAll();
      all.onerror = () => reject(all.error);
      all.onsuccess = () => {
        const records = (all.result || []).filter(item => item?.kind === "saved");
        const items = (records.length ? records.map(savedSummary) : existing || [])
          .sort((a, b) => b.updatedAt - a.updatedAt);
        ensureSavedColors(items);
        if (records.length) {
          try {
            state.db.transaction("routes", "readwrite").objectStore("routes").put({items}, "saved-list");
          } catch {}
        }
        resolve(items);
      };
    };
  });
}

/** Читает полный сохранённый маршрут по id */
function readSavedRoute(savedId) {
  return new Promise((resolve, reject) => {
    const read = state.db.transaction("routes").objectStore("routes").get("saved:" + savedId);
    read.onsuccess = () => resolve(read.result || null);
    read.onerror = () => reject(read.error);
  });
}

/** Записывает маршрут и обновляет лёгкий список */
function writeSavedRoute(record, items) {
  return new Promise((resolve, reject) => {
    const transaction = state.db.transaction("routes", "readwrite");
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore("routes");
    store.put(record, "saved:" + record.savedId);
    store.put({items}, "saved-list");
  });
}

/** Удаляет маршрут и обновляет лёгкий список */
function deleteSavedRecord(savedId, items) {
  return new Promise((resolve, reject) => {
    const transaction = state.db.transaction("routes", "readwrite");
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore("routes");
    store.delete("saved:" + savedId);
    store.put({items}, "saved-list");
  });
}

/** Придумывает название нового сохранённого маршрута */
function formatRouteName() {
  return t("routeName");
}

/** Форматирует дату сохранённого маршрута */
function formatRouteDate(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
  }).format(date);
}

/** Показывает короткое название без старой даты в строке */
function savedRouteTitle(record) {
  const name = record.name || t("routeName");
  const index = name.indexOf(" · ");
  if (index <= 0) return name;
  const suffix = name.slice(index + 3).match(/\s+\(\d+\)$/)?.[0] || "";
  return name.slice(0, index) + suffix;
}

/** Показывает список сохранённых маршрутов */
function renderSavedRoutes() {
  ui["saved-count"].textContent = String(state.savedRoutes.length);
  ui["saved-list"].replaceChildren();
  if (!state.savedRoutes.length) {
    const empty = document.createElement("li");
    empty.className = "saved-empty";
    empty.textContent = t("noSaved");
    ui["saved-list"].append(empty);
    return;
  }
  for (const record of state.savedRoutes) {
    const row = document.createElement("li");
    const active = record.savedId === state.savedId;
    row.className = "saved-row" + (active ? " active" : "");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "saved-open" + (active ? " active" : "");
    open.style.setProperty("--route-color", record.color || savedColors[0]);
    if (active) open.setAttribute("aria-current", "true");
    const dot = document.createElement("span");
    dot.className = "saved-dot";
    const main = document.createElement("span");
    main.className = "saved-main";
    const title = document.createElement("strong");
    title.textContent = savedRouteTitle(record);
    title.title = title.textContent;
    const date = document.createElement("small");
    date.textContent = formatRouteDate(record.createdAt);
    if (active) {
      const badge = document.createElement("span");
      badge.className = "saved-current";
      badge.textContent = t("currentRoute");
      date.append(" ", badge);
    }
    main.append(title, date);
    const stats = document.createElement("span");
    stats.className = "saved-stats";
    const meters = Number(record.meters);
    const minutes = meters > 0 ? Math.max(1, Math.round(meters * 60 / ((record.speed || state.speed) * 1000))) : 0;
    const distance = document.createElement("strong");
    distance.textContent = meters > 0 ? formatDistance(meters) : "";
    const time = document.createElement("small");
    time.textContent = meters > 0 ? formatTime(minutes) : "";
    stats.append(distance, time);
    open.append(dot, main, stats);
    open.onclick = () => openSavedRoute(record.savedId);
    open.addEventListener("mouseenter", () => highlightSavedRoute(record.savedId));
    open.addEventListener("mouseleave", clearSavedHighlight);
    open.addEventListener("focus", () => highlightSavedRoute(record.savedId));
    open.addEventListener("blur", clearSavedHighlight);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "saved-remove";
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg>';
    remove.setAttribute("aria-label", t("removeRoute") + " " + (record.name || ""));
    remove.onclick = () => askDeleteSavedRoute(record.savedId);
    row.append(open, remove);
    ui["saved-list"].append(row);
  }
}

/** Сохраняет текущий маршрут или обновляет уже сохранённый */
async function saveRoute() {
  if (!state.route || state.points.length < 2) return false;
  const existing = state.savedRoutes.find(item => item.savedId === state.savedId);
  const savedId = existing ? existing.savedId : Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let name = existing?.name || formatRouteName();
  if (!existing) {
    const base = name;
    let number = 2;
    while (state.savedRoutes.some(item => item.name === name)) name = base + " (" + number++ + ")";
  }
  const route = state.route ? {...state.route, loadingProfile: false} : null;
  const color = existing?.color || pickSavedColor(state.savedRoutes);
  const record = {
    kind: "saved", version: draftVersion, savedId, name,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
    points: state.points.map(point => [point.lat, point.lng]),
    speed: state.speed,
    route, color,
    path: outlineFromTrack(route?.track),
    segments: state.segments, profiles: state.profiles, elevations: state.elevations,
    layer: ui.layer.value, interval: ui.interval.value, minutes: ui.minutes.value
  };
  const summary = savedSummary(record);
  const savedRoutes = [summary, ...state.savedRoutes.filter(item => item.savedId !== savedId)];
  await nextTask();
  try {
    if (state.db) await writeSavedRoute(record, savedRoutes);
  } catch {
    return false;
  }
  state.savedId = savedId;
  state.savedRoutes = savedRoutes;
  ui.saved.open = true;
  renderSavedRoutes();
  drawSavedRoutes();
  save();
  return true;
}

/** Перед сменой маршрута сохраняет текущий если он уже построен */
async function rememberCurrentRoute() {
  if (state.route && state.points.length >= 2) await saveRoute();
}

/** Сохраняет маршрут и освобождает карту для нового */
async function finishRoute() {
  if (!state.route || state.points.length < 2) return;
  ui.finish.disabled = true;
  ui.save.disabled = true;
  const saved = await saveRoute();
  if (!saved) {
    showRoute();
    return;
  }
  state.savedId = null;
  state.history.length = 0;
  state.future.length = 0;
  changePoints([], false);
  renderSavedRoutes();
  showStatus(t("routeFinished"));
}

/** Очищает текущую карту для нового маршрута */
function clearRoute() {
  state.savedId = null;
  state.history.length = 0;
  state.future.length = 0;
  changePoints([], false);
  renderSavedRoutes();
}

/** Открывает сохранённый маршрут */
async function openSavedRoute(savedId) {
  await rememberCurrentRoute();
  const summary = state.savedRoutes.find(item => item.savedId === savedId);
  if (!summary) return;
  let record = null;
  try {
    if (state.db) record = await readSavedRoute(savedId);
  } catch {
    return;
  }
  if (!record) return;
  state.savedId = record.savedId;
  state.speed = record.speed || 4;
  ui.speed.value = state.speed;
  if (record.interval) ui.interval.value = record.interval;
  if (record.minutes) ui.minutes.value = record.minutes;
  if (record.layer) state.setLayer(record.layer);
  const restore = list => (list || []).map(point => L.latLng(point));
  const points = restore(record.points);
  state.history = [];
  state.future = [];
  state.segments = new Map(record.segments || []);
  state.profiles = new Map(record.profiles || []);
  state.elevations = new Map(record.elevations || []);
  const restored = record.route?.key && routeMatches(record.route, points) ? record.route : null;
  changePoints(points, false, restored);
  fitRoute();
  state.fitPending = !state.route?.profile;
  renderSavedRoutes();
}

/** Спрашивает подтверждение перед удалением сохранённого маршрута */
function askDeleteSavedRoute(savedId) {
  const record = state.savedRoutes.find(item => item.savedId === savedId);
  if (!record) return;
  const dialog = ui["confirm-delete"];
  ui["confirm-route-name"].textContent = savedRouteTitle(record);
  state.pendingDelete = savedId;
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    state.pendingDelete = null;
    if (confirm(t("confirmDeleteTitle") + "\n\n" + savedRouteTitle(record))) deleteSavedRoute(savedId);
  }
}

/** Удаляет маршрут из сохранённых */
async function deleteSavedRoute(savedId) {
  const savedRoutes = state.savedRoutes.filter(item => item.savedId !== savedId);
  await nextTask();
  try {
    if (state.db) await deleteSavedRecord(savedId, savedRoutes);
  } catch {
    return;
  }
  state.savedRoutes = savedRoutes;
  if (state.savedId === savedId) {
    state.savedId = null;
    save();
  }
  renderSavedRoutes();
  drawSavedRoutes();
}

/** Убирает из кэша участки, которых нет в текущей истории */
function pruneCache() {
  const states = [state.points, ...state.history, ...state.future];
  const segments = new Set();
  const routes = new Set();
  for (const points of states) {
    if (!points?.length) continue;
    const keys = points.map(pointKey);
    const key = keys.join("|");
    routes.add(key);
    routes.add([...keys].reverse().join("|"));
    for (let i = 1; i < keys.length; i++) {
      segments.add(keys[i - 1] + "|" + keys[i]);
      segments.add(keys[i] + "|" + keys[i - 1]);
    }
  }
  for (const key of state.pending.keys()) {
    segments.add(key);
    const [first, last] = key.split("|");
    segments.add(last + "|" + first);
  }
  if (state.prefetch && state.points.length) {
    const start = pointKey(state.points.at(-1));
    const end = state.prefetch.end || state.prefetch.raw;
    segments.add(start + "|" + end);
    segments.add(end + "|" + start);
  }
  for (const key of state.segments.keys()) if (!segments.has(key)) state.segments.delete(key);
  for (const key of state.elevations.keys()) if (!segments.has(key)) state.elevations.delete(key);
  for (const key of state.profiles.keys()) if (!routes.has(key)) state.profiles.delete(key);
}

/** Сохраняет точки, готовый маршрут и кэш участков в одной транзакции */
function save() {
  state.revision++;
  if (!state.db) return;
  const id = ++state.saveId;
  const points = state.points.map(point => [point.lat, point.lng]);
  pruneCache();
  const finish = key => {
    if (id !== state.saveId) return;
    ui.storage.textContent = t(key);
    ui.storage.className = key === "unsaved" ? "error" : "";
  };
  finish("saving");
  try {
    const transaction = state.db.transaction("routes", "readwrite");
    transaction.oncomplete = () => finish(points.length ? "saved" : "cleared");
    transaction.onabort = () => finish("unsaved");
    const store = transaction.objectStore("routes");
    store.put({
      version: draftVersion, savedId: state.savedId, points, speed: state.speed,
      route: state.route ? {...state.route, loadingProfile: false} : null,
      segments: state.segments, profiles: state.profiles, elevations: state.elevations,
      history: state.history, future: state.future, layer: ui.layer.value,
      interval: ui.interval.value, minutes: ui.minutes.value
    }, "current");
  } catch {
    finish("unsaved");
  }
}

/** Откладывает запись черновика, чтобы не дёргать базу на каждую мелочь */
function scheduleSave(delay = 120) {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    state.saveTimer = 0;
    save();
  }, delay);
}

/** Сбрасывает отложенную запись черновика */
function flushSave() {
  if (!state.saveTimer) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = 0;
  save();
}

/** Перерисовывает график высот в следующем кадре */
function scheduleChart() {
  if (state.chartFrame) return;
  state.chartFrame = requestAnimationFrame(() => {
    state.chartFrame = 0;
    drawChart();
  });
}

/** Перерисовывает подписи и стрелки в следующем кадре */
function scheduleLabels() {
  if (state.labelFrame) return;
  state.labelFrame = requestAnimationFrame(() => {
    state.labelFrame = 0;
    drawLabels();
  });
}

/** Возвращает предыдущее или следующее состояние точек */
function step(from, to) {
  if (!from.length) return;
  to.push(state.points);
  changePoints(from.pop(), false);
}

/** Показывает геопозицию если браузер её предоставил */
function locate(manual) {
  const fail = () => {
    if (manual) {
      showStatus(t("noLocation"), true);
    }
  };
  if (!navigator.geolocation) {
    fail();
    return;
  }
  navigator.geolocation.getCurrentPosition(({coords}) => {
    const point = [coords.latitude, coords.longitude];
    state.location.clearLayers();
    L.circleMarker(point, {radius: 6, color: "#fff", weight: 2, fillColor: "#2578ba", fillOpacity: 1, interactive: false}).addTo(state.location);
    if (manual || !state.touchedMap) state.map.setView(point, 14);
  }, fail, {timeout: 7000, maximumAge: 60000});
}

/** Меняет подпись поверх карты */
function showStatus(message, error = false) {
  const status = ui["map-status"];
  status.textContent = message;
  status.classList.toggle("error", error);
  status.classList.toggle("busy", message.includes("…"));
  ui["map-feedback"].hidden = !message && ui.retry.hidden;
}

/** Добавляет точку в конец маршрута */
function addPoint(point) {
  if (state.points.at(-1)?.distanceTo(point) < 3) return;
  changePoints([...state.points, point]);
}

/** Ключ зависит только от концов одного участка */
function pointKey(point) {
  return point.lng.toFixed(6) + "," + point.lat.toFixed(6);
}

/** Находит сохранённый участок по двум ключам точек */
function segmentRef(first, last) {
  if (state.segments.has(first + "|" + last)) return {key: first + "|" + last, reversed: false};
  if (state.segments.has(last + "|" + first)) return {key: last + "|" + first, reversed: true};
  return null;
}

/** Возвращает готовую линию в нужном направлении */
function segmentBetween(start, end) {
  const ref = segmentRef(pointKey(start), pointKey(end));
  if (!ref) return null;
  const segment = state.segments.get(ref.key);
  if (!ref.reversed) return {key: ref.key, reversed: false, track: segment.track, meters: segment.meters};
  return {key: ref.key, reversed: true, meters: segment.meters, track: [...segment.track].reverse()};
}

/** Проверяет, что снимок маршрута подходит текущим точкам */
function routeMatches(route, points) {
  if (!route || !Array.isArray(route.track) || !Array.isArray(route.distances)) return false;
  if (route.track.length < 2 || route.track.length !== route.distances.length) return false;
  if (!Number.isFinite(route.meters)) return false;
  return route.key === points.map(pointKey).join("|");
}

/** Отменяет заранее запрошенный участок, если он не понадобился */
function cancelPrefetch() {
  if (!state.prefetch) return;
  const prefetch = state.prefetch;
  state.prefetch = null;
  prefetch.controller.abort();
}

/** Открывает пример и притягивает его точки к тропам */
async function loadExample() {
  const points = await Promise.all(example.map(([lat, lng]) => snapPoint(L.latLng(lat, lng))));
  changePoints(points);
  fitRoute();
  state.fitPending = true;
}

/** Притягивает точку к ближайшей тропе или дороге через OSRM, затем Valhalla */
async function snapPoint(point, signal) {
  try {
    const url = `https://routing.openstreetmap.de/routed-foot/nearest/v1/driving/${pointKey(point)}?number=1`;
    const result = await getJson(url, signal, 2000);
    const location = result.code === "Ok" ? result.waypoints?.[0]?.location : null;
    if (Array.isArray(location) && location.every(Number.isFinite)) {
      return L.latLng(location[1], location[0]);
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  try {
    const query = {locations: [{lat: point.lat, lon: point.lng}], costing: "pedestrian"};
    const url = `https://valhalla1.openstreetmap.de/locate?json=${encodeURIComponent(JSON.stringify(query))}`;
    const result = await getJson(url, signal, 2500);
    const item = Array.isArray(result) ? result[0] : result;
    const edge = item?.edges?.[0];
    const lat = Number(edge?.correlated_lat ?? edge?.lat);
    const lng = Number(edge?.correlated_lon ?? edge?.lon);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return L.latLng(lat, lng);
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  return point;
}

/** Добавляет точку сразу, а притягивание и маршрут доделывает в фоне */
function addClickedPoint(raw) {
  if (state.points.at(-1)?.distanceTo(raw) < 3) return;
  const prefetch = state.prefetch;
  const matches = prefetch && prefetch.raw === pointKey(raw);
  let snapPromise = null;
  let snapped = null;
  if (matches) {
    state.prefetch = null;
    snapped = prefetch.snapped;
    snapPromise = prefetch.snap;
  } else {
    cancelPrefetch();
  }
  if (snapped) {
    addPoint(snapped);
    return;
  }
  ui.retry.hidden = true;
  state.touchedMap = true;
  state.fitPending = false;
  state.history.push(state.points);
  state.future.length = 0;
  state.request?.abort();
  clearTimeout(state.heightTimer);
  const points = [...state.points, raw];
  state.points = points;
  state.route = null;
  state.request = new AbortController();
  const signal = state.request.signal;
  state.labels.clearLayers();
  state.arrows.clearLayers();
  state.line.clearLayers();
  const parts = points.slice(1).map((end, index) => ({
    start: points[index], end, segment: segmentBetween(points[index], end)
  }));
  showParts(parts);
  showPoints();
  showRoute();
  save();
  showStatus(t("snapping"));
  const finish = point => {
    if (signal.aborted) return;
    const last = state.points.at(-1);
    if (!last?.equals(raw)) return;
    const finalPoint = point?.distanceTo ? point : raw;
    if (!finalPoint.equals(raw)) {
      state.points = [...state.points.slice(0, -1), finalPoint];
      showPoints();
    }
    if (state.points.length < 2) {
      showStatus(t("next"));
      save();
      return;
    }
    buildRoute(state.points, signal);
  };
  const snapping = snapPromise || snapPoint(raw, signal);
  snapping.then(finish).catch(() => {
    if (!signal.aborted) finish(raw);
  });
}

/** Начинает запрос участка до последней точки ещё при нажатии на карту */
function prefetchPoint(point) {
  const start = state.points.at(-1);
  if (!start || start.distanceTo(point) < 3) return;
  cancelPrefetch();
  const controller = new AbortController();
  const prefetch = {controller, raw: pointKey(point), snapped: null, end: null, snap: null};
  prefetch.snap = snapPoint(point, controller.signal);
  prefetch.snap.then(snapped => {
    if (controller.signal.aborted) return;
    prefetch.snapped = snapped;
    prefetch.end = pointKey(snapped);
    if (start.distanceTo(snapped) < 3 || segmentBetween(start, snapped)) return;
    fetchSegment(start, snapped, controller.signal).catch(() => {});
  }).catch(() => {});
  state.prefetch = prefetch;
}

/** Меняет набор точек без повторной прокладки готовых участков */
function changePoints(points, remember = true, restored = null) {
  ui.retry.hidden = true;
  state.touchedMap = true;
  state.fitPending = false;
  cancelPrefetch();
  if (remember) {
    state.history.push(state.points);
    state.future.length = 0;
  }
  state.request?.abort();
  clearTimeout(state.heightTimer);
  state.points = points;
  state.route = routeMatches(restored, points) ? {...restored} : null;
  state.request = new AbortController();
  state.labels.clearLayers();
  state.arrows.clearLayers();
  state.line.clearLayers();
  if (state.route && !state.route.profile) {
    const keys = points.map(pointKey);
    const reverse = state.profiles.get([...keys].reverse().join("|"));
    const profile = state.profiles.get(keys.join("|")) || (reverse && [...reverse].reverse());
    if (profile) state.route.profile = profile;
  }
  if (state.route) {
    state.route.keys = points.map(pointKey);
    state.route.loadingProfile = false;
    if (state.route.profile) keepRouteHeights(state.route, state.route.profile);
    drawRoute();
    scheduleLabels();
  }
  showPoints();
  showRoute();
  save();
  if (points.length < 2) {
    showStatus(t(points.length ? "next" : "first"));
    return;
  }
  if (state.route) {
    if (state.route.profile) {
      showStatus(t("more"));
    } else {
      state.route.loadingProfile = true;
      showRoute();
      showStatus(t("elevation"));
      state.heightTimer = setTimeout(() => loadHeights(state.request.signal), 500);
    }
    return;
  }
  buildRoute(points, state.request.signal);
}

/** Показывает одну общую метку для совпадающих старта и финиша */
async function showPoints() {
  const token = ++state.pointsToken;
  ui.points.replaceChildren();
  state.markers.clearLayers();
  const points = state.points;
  const count = points.length;
  const closed = count > 2 && points[0].equals(points.at(-1));
  const fragment = document.createDocumentFragment();
  let index = 0;
  while (index < count && token === state.pointsToken) {
    const deadline = performance.now() + 4;
    while (index < count && performance.now() < deadline) {
      const point = points[index];
      const label = t(index === 0 ? "start" : index === count - 1 ? "end" : "point");
      const row = document.createElement("li");
      row.innerHTML = `<span class="number">${index + 1}</span><div><strong>${label}</strong><small>${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</small></div><button class="point-remove" aria-label="${t("remove")} ${index + 1}"><svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg></button>`;
      row.querySelector("button").onclick = () => changePoints(state.points.filter((_, position) => position !== index));
      fragment.append(row);
      if (!(closed && index === count - 1)) {
        const shared = closed && index === 0;
        const last = index === count - 1 || shared;
        const icon = L.divIcon({
          className: ["marker", index === 0 ? "start" : index === count - 1 ? "finish" : "", last ? "last" : ""].filter(Boolean).join(" "),
          html: "", iconSize: [28, 28], iconAnchor: [14, 14]
        });
        const title = shared ? t("start") + " / " + t("end") : last ? label + " · " + t("lastPoint") : label;
        const pin = L.marker(point, {icon, draggable: true, title}).addTo(state.markers);
        pin.on("dragend", () => {
          const moved = [...state.points];
          moved[index] = pin.getLatLng().wrap();
          if (shared) moved[count - 1] = moved[index];
          changePoints(moved);
        });
      }
      index++;
    }
    if (index < count && token === state.pointsToken) await nextTask();
  }
  if (token !== state.pointsToken) return;
  ui.points.append(fragment);
  ui["point-count"].textContent = count;
  ui.fit.disabled = count === 0;
  ui.clear.disabled = count === 0;
  ui.undo.disabled = !state.history.length;
  ui.redo.disabled = !state.future.length;
  ui.reverse.disabled = count < 2;
  ui.loop.disabled = count < 2 || closed || points[0].distanceTo(points.at(-1)) < 3;
}

/** Помещает маршрут или его опорные точки в границы карты */
function fitRoute() {
  if (!state.points.length) return;
  state.map.invalidateSize({pan: false});
  const track = state.route?.track ?? [];
  const bounds = L.latLngBounds([...state.points, ...track.map(([lon, lat]) => [lat, lon])]);
  state.map.fitBounds(bounds, {paddingTopLeft: [innerWidth > 700 ? 360 : 28, 40], paddingBottomRight: [65, 36], animate: false, maxZoom: 16});
}

/** Читает JSON с ограничением времени */
async function getJson(url, signal, timeout = 18000) {
  const limit = AbortSignal.timeout(timeout);
  const response = await fetch(url, {signal: signal ? AbortSignal.any([signal, limit]) : limit});
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

/** Проверяет линию и считает длину если сервис её не прислал */
function readRoute(track, meters) {
  if (!Array.isArray(track) || track.length < 2) throw new Error("empty");
  const line = track.map(pair => [Number(pair[0]), Number(pair[1])]);
  if (!line.every(pair => pair.every(Number.isFinite))) throw new Error("empty");
  const length = Number(meters) || trackDistances(line).at(-1);
  if (!(length >= 1)) throw new Error("empty");
  return {track: line, meters: length};
}

/** Прокладывает участок по пешеходному OSRM */
async function routeFromOsrm(start, end, signal) {
  const points = pointKey(start) + ";" + pointKey(end);
  const url = `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${points}?overview=full&geometries=geojson&steps=false`;
  const result = await getJson(url, signal, 5000);
  if (result.code !== "Ok") throw new Error("empty");
  const route = result.routes?.[0];
  return readRoute(route?.geometry?.coordinates, route?.distance);
}

/** Разбирает polyline6 из ответа Valhalla */
function decodePolyline(text, precision = 1e6) {
  const coords = [];
  let lat = 0;
  let lon = 0;
  let index = 0;
  const next = () => {
    let shift = 0;
    let value = 0;
    let byte;
    do {
      if (index >= text.length) throw new Error("empty");
      byte = text.charCodeAt(index++) - 63;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (index < text.length) {
    lat += next();
    lon += next();
    coords.push([lon / precision, lat / precision]);
  }
  return coords;
}

/** Прокладывает участок по пешеходной Valhalla */
async function routeFromValhalla(start, end, signal) {
  const query = {
    locations: [{lat: start.lat, lon: start.lng}, {lat: end.lat, lon: end.lng}],
    costing: "pedestrian", units: "kilometers"
  };
  const url = `https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(JSON.stringify(query))}`;
  const result = await getJson(url, signal, 5000);
  const shape = result.trip?.legs?.[0]?.shape;
  if (typeof shape !== "string") throw new Error("empty");
  return readRoute(decodePolyline(shape), Number(result.trip?.summary?.length) * 1000);
}

/** Прокладывает участок через BRouter как запасной вариант */
async function routeFromBrouter(start, end, signal) {
  const key = pointKey(start) + "|" + pointKey(end);
  const params = new URLSearchParams({
    lonlats: key, profile: "hiking-beta", "profile:prefer_hiking_routes": "0",
    alternativeidx: "0", format: "geojson"
  });
  const result = await getJson(`https://brouter.de/brouter?${params}`, signal);
  const feature = result.features?.find(item => item.geometry?.type === "LineString");
  return readRoute(feature?.geometry?.coordinates, Number(feature?.properties?.["track-length"]));
}

/** Запрашивает ровно одну пару соседних точек */
async function requestSegment(start, end, signal) {
  const key = pointKey(start) + "|" + pointKey(end);
  let route = null;
  let error = new Error("empty");
  for (const provider of [routeFromOsrm, routeFromValhalla, routeFromBrouter]) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      route = await provider(start, end, signal);
      break;
    } catch (nextError) {
      if (signal?.aborted) throw nextError;
      error = nextError;
    }
  }
  if (!route) throw error;
  state.segments.set(key, route);
  scheduleSave();
}

/** Общий запрос переживает быстрые клики и возврат по истории */
function fetchSegment(start, end, signal) {
  const key = [pointKey(start), pointKey(end)].sort().join("|");
  if (!state.pending.has(key)) {
    const job = requestSegment(start, end, signal).finally(() => state.pending.delete(key));
    state.pending.set(key, job);
  }
  return state.pending.get(key);
}

/** Накапливает длину для привязки высот и меток к линии */
function trackDistances(track) {
  const distances = [0];
  for (let i = 1; i < track.length; i++) {
    const [lon, lat] = track[i];
    const [beforeLon, beforeLat] = track[i - 1];
    distances.push(distances[i - 1] + L.latLng(lat, lon).distanceTo([beforeLat, beforeLon]));
  }
  return distances;
}

/** Показывает готовые части отдельно от ожидающих и ошибочных */
function showParts(parts) {
  state.line.clearLayers();
  let length = 0;
  for (const part of parts) {
    if (part.segment) {
      drawPart(part.segment.track);
      length += part.segment.meters;
    } else {
      L.polyline([part.start, part.end], {
        color: part.failed ? "#a32618" : "#cf512f", dashArray: "5 7", interactive: false,
        renderer: state.routeCanvas
      }).addTo(state.line);
    }
  }
  if (length) {
    ui.distance.textContent = formatDistance(length);
    ui.time.textContent = formatTime(Math.max(1, Math.round(length * 60 / (state.speed * 1000))));
  }
}

/** Заполняет только разрывы и ограничивает число одновременных запросов */
async function buildRoute(points, signal) {
  const parts = points.slice(1).map((end, i) => ({
    start: points[i], end, segment: segmentBetween(points[i], end)
  }));
  const missing = parts.filter(part => !part.segment);
  if (missing.length) {
    showParts(parts);
    showStatus(t("routing"));
    const worker = async () => {
      while (missing.length && !signal.aborted) {
        const part = missing.shift();
        try {
          if (!segmentBetween(part.start, part.end)) await fetchSegment(part.start, part.end);
          part.segment = segmentBetween(part.start, part.end);
        } catch {
          part.failed = true;
        }
        if (signal.aborted) return;
        showParts(parts);
        showStatus(t("routing") + " " + parts.filter(item => item.segment).length + "/" + parts.length);
      }
    };
    await Promise.all([worker(), worker()]);
    if (signal.aborted || state.points.length !== points.length ||
      state.points.some((point, index) => !point.equals(points[index]))) return;
    const failed = parts.findIndex(part => !part.segment);
    if (failed >= 0) {
      ui.retry.hidden = false;
      showStatus(t("failedPart") + " " + (failed + 1) + "–" + (failed + 2) + ". " + t("noRoute"), true);
      return;
    }
  }
  const track = [];
  let meters = 0;
  let steps = 0;
  for (const {segment} of parts) {
    meters += segment.meters;
    for (const point of segment.track) {
      const last = track.at(-1);
      if (!last || point[0] !== last[0] || point[1] !== last[1]) track.push(point);
      steps++;
      if ((steps & 2047) === 0) {
        await nextTask();
        if (signal.aborted || state.points.length !== points.length ||
          state.points.some((item, index) => !item.equals(points[index]))) return;
      }
    }
  }
  if (signal.aborted || state.points.length !== points.length ||
    state.points.some((item, index) => !item.equals(points[index]))) return;
  const keys = points.map(pointKey);
  const key = keys.join("|");
  const reverse = state.profiles.get([...keys].reverse().join("|"));
  const profile = state.profiles.get(key) || (reverse && [...reverse].reverse());
  state.route = {key, keys, track, distances: trackDistances(track), meters, profile, loadingProfile: !profile};
  drawRoute();
  scheduleLabels();
  showRoute();
  if (profile) keepRouteHeights(state.route, profile);
  save();
  if (profile) {
    showStatus(t("more"));
    return;
  }
  showStatus(t("elevation"));
  state.heightTimer = setTimeout(() => loadHeights(signal), 500);
}

/** Рисует трек тонкой двойной линией с красными краями */
function drawPart(track) {
  const latlngs = track.map(([lon, lat]) => [lat, lon]);
  const style = {interactive: false, lineCap: "round", lineJoin: "round", renderer: state.routeCanvas};
  L.polyline(latlngs, {...style, color: "#d34a33", weight: 5.6}).addTo(state.line);
  L.polyline(latlngs, {...style, color: "#fff8ea", weight: 2.4}).addTo(state.line);
}

/** Выбирает цвет линии по уклону в процентах */
function slopeColor(grade) {
  if (grade <= -10) return "#173f73";
  if (grade <= -6) return "#245f9e";
  if (grade <= -3) return "#3c89c4";
  if (grade <= -1) return "#6aaed6";
  if (grade < 1) return "#7b9083";
  if (grade < 3) return "#e5c347";
  if (grade < 6) return "#ef953c";
  if (grade < 10) return "#d94a35";
  if (grade < 15) return "#a8325f";
  return "#7b2f8f";
}

/** Возвращает высоту на расстоянии по профилю маршрута */
function routeHeight(route, distance) {
  const count = route.profile.length - 1;
  const total = route.distances.at(-1);
  if (!count || !total) return route.profile[0] || 0;
  const position = Math.min(count, Math.max(0, distance / total * count));
  const start = Math.floor(position);
  const end = Math.min(count, start + 1);
  return route.profile[start] + (route.profile[end] - route.profile[start]) * (position - start);
}

/** Считает уклон по сглаженному окну вокруг расстояния */
function routeGrade(route, distance) {
  const total = route.distances.at(-1);
  const half = Math.min(50, total / 2);
  const start = Math.max(0, distance - half);
  const end = Math.min(total, distance + half);
  if (end - start < 1) return 0;
  return (routeHeight(route, end) - routeHeight(route, start)) / (end - start) * 100;
}

/** Рисует линию маршрута обычную или раскрашенную по уклону */
function drawRoute() {
  const route = state.route;
  const token = ++state.routeToken;
  state.line.clearLayers();
  if (!route) return;
  if (!ui.profile.open || !route.profile) {
    drawPart(route.track);
    return;
  }
  drawSlopeRoute(route, token);
}

/** Собирает и рисует цветные участки без долгой блокировки кадра */
async function drawSlopeRoute(route, token) {
  const groups = [];
  let group = null;
  let index = 1;
  while (index < route.track.length && token === state.routeToken && state.route === route) {
    const deadline = performance.now() + 4;
    while (index < route.track.length && performance.now() < deadline) {
      const start = route.distances[index - 1];
      const end = route.distances[index];
      if (end > start) {
        const color = slopeColor(routeGrade(route, (start + end) / 2));
        if (!group || group.color !== color) {
          group = {color, points: [route.track[index - 1], route.track[index]]};
          groups.push(group);
        } else {
          group.points.push(route.track[index]);
        }
      }
      index++;
    }
    if (index < route.track.length && token === state.routeToken && state.route === route) await nextTask();
  }
  if (token !== state.routeToken || state.route !== route) return;
  const style = {interactive: false, lineCap: "round", lineJoin: "round", renderer: state.routeCanvas};
  for (let i = 0; i < groups.length; i += 30) {
    if (token !== state.routeToken || state.route !== route) return;
    for (const part of groups.slice(i, i + 30)) {
      const latlngs = part.points.map(([lon, lat]) => [lat, lon]);
      L.polyline(latlngs, {...style, color: part.color, weight: 5.6}).addTo(state.line);
      L.polyline(latlngs, {...style, color: "#fff8ea", weight: 2.4}).addTo(state.line);
    }
    if (i + 30 < groups.length) await nextTask();
  }
}

/** Размещает подписи по накопленной длине с учётом масштаба и скорости */
function drawLabels() {
  state.labels.clearLayers();
  const route = state.route;
  if (!route) return;
  const zoom = state.map.getZoom();
  const autoStep = zoom >= 16 ? 500 : zoom >= 13 ? 1000 : zoom >= 11 ? 5000 : 10000;
  const step = ui.interval.value === "auto" ? autoStep : Number(ui.interval.value);
  const minutes = Number(ui.minutes.value);
  const times = minutes * state.speed * 1000 / 60;
  const used = [];
  const width = 72;
  const height = 26;
  const {distances, track, meters} = route;
  for (const [gap, clock] of [[step, false], [times, true]]) {
    if (!gap) continue;
    let index = 1;
    for (let n = 1; n * gap < meters; n++) {
      const target = n * gap / meters * distances.at(-1);
      while (index < track.length - 1 && distances[index] < target) index++;
      const fraction = (target - distances[index - 1]) / (distances[index] - distances[index - 1] || 1);
      const [lon, lat] = track[index - 1];
      const [endLon, endLat] = track[index];
      const point = [lat + (endLat - lat) * fraction, lon + (endLon - lon) * fraction];
      const offset = clock && step ? 24 : 0;
      const pixel = state.map.project(point).add([0, offset]);
      if (used.some(other => Math.abs(other.x - pixel.x) < width && Math.abs(other.y - pixel.y) < height)) continue;
      used.push(pixel);
      const text = clock ? formatTime(n * minutes) : number.format(n * gap / 1000) + " " + t("km");
      const icon = L.divIcon({
        className: clock ? "milestone clock" : "milestone",
        html: `<span>${text}</span>`, iconSize: [width, height], iconAnchor: [width / 2, height / 2 - offset]
      });
      L.marker(point, {icon, keyboard: false, interactive: false, zIndexOffset: -1000}).addTo(state.labels);
    }
  }
  drawArrows();
}

/** Расставляет стрелки по видимой части пути без долгой блокировки */
async function drawArrows() {
  const token = ++state.arrowToken;
  state.arrows.clearLayers();
  const route = state.route;
  if (!route) return;
  const {map} = state;
  const size = map.getSize();
  const occupied = [...state.labels.getLayers(), ...state.markers.getLayers()]
    .map(marker => map.latLngToContainerPoint(marker.getLatLng()));
  const visible = L.bounds([-20, -20], [size.x + 20, size.y + 20]);
  const found = [];
  let previous;
  let remaining = 52;
  let index = 0;
  while (index < route.track.length && token === state.arrowToken && state.route === route) {
    const deadline = performance.now() + 4;
    while (index < route.track.length && performance.now() < deadline) {
      const [lon, lat] = route.track[index++];
      const end = map.latLngToContainerPoint([lat, lon]);
      const start = previous;
      previous = end;
      if (!start || start.equals(end)) continue;
      const length = start.distanceTo(end);
      const delta = end.subtract(start);
      const angle = Math.atan2(delta.y, delta.x);
      while (remaining <= length) {
        const position = start.add(delta.multiplyBy(remaining / length));
        remaining += 110;
        if (!visible.contains(position)) continue;
        // При совпадении встречных стрелок сдвигаем вторую вдоль линии
        if (occupied.some(point => point.distanceTo(position) < 34)) {
          if (remaining - 110 + 40 > length) continue;
          position.x += 40 * Math.cos(angle);
          position.y += 40 * Math.sin(angle);
          if (occupied.some(point => point.distanceTo(position) < 34)) continue;
        }
        occupied.push(position);
        found.push({point: map.containerPointToLatLng(position), angle});
      }
      remaining -= length;
    }
    if (index < route.track.length && token === state.arrowToken && state.route === route) await nextTask();
  }
  if (token !== state.arrowToken || state.route !== route) return;
  for (let i = 0; i < found.length; i++) {
    if (i && i % 40 === 0) {
      await nextTask();
      if (token !== state.arrowToken || state.route !== route) return;
    }
    const {point, angle} = found[i];
    const icon = L.divIcon({
      className: "direction", iconSize: [13, 13],
      html: `<i style="transform:rotate(${angle}rad)"></i>`
    });
    L.marker(point, {icon, interactive: false, keyboard: false, zIndexOffset: -2000}).addTo(state.arrows);
  }
}

/** Добавляет высоты к текущему треку */
async function loadHeights(signal) {
  const route = state.route;
  if (!route) return;
  route.loadingProfile = true;
  showRoute();
  showStatus(t("elevation"));
  try {
    const profile = await getProfile(route, signal);
    if (signal.aborted || state.route !== route) return;
    route.profile = profile;
    state.profiles.set(route.key, profile);
    keepRouteHeights(route, profile);
    showStatus(t("more"));
  } catch {
    if (signal.aborted || state.route !== route) return;
    ui.retry.hidden = false;
    showStatus(t("noHeight"), true);
  }
  route.loadingProfile = false;
  showRoute();
  drawRoute();
  if (state.fitPending) fitRoute();
  state.fitPending = false;
  save();
}

/** Строит общий профиль из высот сохранённых участков */
async function getProfile(route, signal) {
  const refs = [];
  for (let i = 1; i < route.keys.length; i++) {
    const ref = segmentRef(route.keys[i - 1], route.keys[i]);
    if (!ref) throw new Error("missing");
    refs.push(ref);
  }
  const missing = refs.map(ref => ref.key).filter((key, index, list) =>
    !state.elevations.has(key) && list.indexOf(key) === index);
  if (missing.length) {
    let next = 0;
    const worker = async () => {
      while (next < missing.length && !signal.aborted) {
        const key = missing[next++];
        const segment = state.segments.get(key);
        if (!segment) continue;
        const heights = await fetchElevation(segment, signal);
        if (signal.aborted) return;
        state.elevations.set(key, heights);
        scheduleSave();
      }
    };
    await Promise.all([worker(), worker()]);
    if (signal.aborted) return null;
    if (refs.some(ref => !state.elevations.has(ref.key))) throw new Error("elevation");
  }
  const parts = refs.map(ref => {
    const segment = state.segments.get(ref.key);
    const distances = trackDistances(segment.track);
    const raw = state.elevations.get(ref.key);
    return {
      length: distances.at(-1),
      heights: ref.reversed ? [...raw].reverse() : raw
    };
  });
  const length = route.distances.at(-1);
  const count = Math.min(100, Math.max(2, Math.ceil(length / 25) + 1));
  const values = [];
  let partIndex = 0;
  let partStart = 0;
  for (let i = 0; i < count; i++) {
    const distance = length * i / (count - 1);
    while (partIndex < parts.length - 1 && partStart + parts[partIndex].length < distance) {
      partStart += parts[partIndex].length;
      partIndex++;
    }
    const part = parts[partIndex];
    const local = part.length ? Math.min(1, Math.max(0, (distance - partStart) / part.length)) : 0;
    const position = local * (part.heights.length - 1);
    const start = Math.floor(position);
    const end = Math.min(part.heights.length - 1, start + 1);
    values.push(part.heights[start] + (part.heights[end] - part.heights[start]) * (position - start));
  }
  return smoothHeights(values, length / (count - 1));
}

/** Сохраняет высоты старого профиля как набор участков */
function keepRouteHeights(route, profile) {
  if (!route.keys || !profile?.length) return;
  const total = route.distances.at(-1);
  let offset = 0;
  for (let i = 1; i < route.keys.length; i++) {
    const ref = segmentRef(route.keys[i - 1], route.keys[i]);
    if (!ref) continue;
    const segment = state.segments.get(ref.key);
    const distances = trackDistances(segment.track);
    const length = distances.at(-1);
    if (!state.elevations.has(ref.key)) {
      const count = Math.min(100, Math.max(2, Math.ceil(length / 25) + 1));
      const heights = [];
      for (let j = 0; j < count; j++) {
        const fraction = total ? Math.min(1, (offset + length * j / (count - 1)) / total) : 0;
        const position = fraction * (profile.length - 1);
        const start = Math.floor(position);
        const end = Math.min(profile.length - 1, start + 1);
        heights.push(profile[start] + (profile[end] - profile[start]) * (position - start));
      }
      state.elevations.set(ref.key, ref.reversed ? heights.reverse() : heights);
    }
    offset += length;
  }
}

/** Запрашивает высоты одной линии с равным шагом */
async function fetchElevation(segment, signal) {
  const distances = trackDistances(segment.track);
  const length = distances.at(-1);
  const count = Math.min(100, Math.max(2, Math.ceil(length / 25) + 1));
  const samples = [];
  let index = 1;
  for (let i = 0; i < count; i++) {
    const distance = length * i / (count - 1);
    while (index < segment.track.length - 1 && distances[index] < distance) index++;
    const start = distances[index - 1];
    const fraction = (distance - start) / (distances[index] - start || 1);
    const [lon, lat] = segment.track[index - 1];
    const [nextLon, nextLat] = segment.track[index];
    const dx = ((nextLon - lon + 540) % 360) - 180;
    samples.push({
      lon: (((lon + dx * fraction + 540) % 360) - 180).toFixed(5),
      lat: (lat + (nextLat - lat) * fraction).toFixed(5)
    });
  }
  const params = new URLSearchParams({
    latitude: samples.map(point => point.lat).join(","),
    longitude: samples.map(point => point.lon).join(",")
  });
  const data = await getJson(`https://api.open-meteo.com/v1/elevation?${params}`, signal);
  if (data.elevation?.length !== count || !data.elevation.every(Number.isFinite)) throw new Error("elevation");
  return data.elevation;
}

/** Убирает одиночные скачки и сглаживает шум в пределах ста метров */
function smoothHeights(values, step) {
  const radius = Math.min(3, Math.floor(100 / step));
  if (!radius || values.length < 5) return values;
  const median = values.map((value, i) => {
    const start = Math.max(0, i - radius);
    const end = Math.min(values.length, i + radius + 1);
    const nearby = values.slice(start, end).sort((a, b) => a - b);
    const mid = Math.floor(nearby.length / 2);
    return nearby.length % 2 ? nearby[mid] : (nearby[mid - 1] + nearby[mid]) / 2;
  });
  return median.map((value, i) => {
    let total = 0;
    let weight = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(i + radius, median.length - 1); j++) {
      const part = radius + 1 - Math.abs(i - j);
      total += median[j] * part;
      weight += part;
    }
    return Math.round(total / weight * 10) / 10;
  });
}

/** Учитывает вершины и впадины только после заметной смены направления */
function heightTotals(profile) {
  let up = 0;
  let down = 0;
  let base = profile[0];
  let peak = base;
  for (const height of profile.slice(1)) {
    if (peak > base && peak - height >= 4) {
      up += peak - base;
      base = peak;
    } else if (peak < base && height - peak >= 4) {
      down += base - peak;
      base = peak;
    }
    if (peak === base) {
      if (Math.abs(height - base) >= 4) peak = height;
    } else {
      peak = peak > base ? Math.max(peak, height) : Math.min(peak, height);
    }
  }
  const change = profile.at(-1) - base;
  up += Math.max(change, 0);
  down += Math.max(-change, 0);
  return {up: Math.round(up), down: Math.round(down)};
}

/** Обновляет показатели и доступность файла */
function showRoute() {
  const route = state.route;
  const profile = route?.profile;
  ui.export.disabled = !route;
  ui.save.disabled = !route;
  ui.finish.disabled = !route;
  ui.distance.textContent = route ? formatDistance(route.meters) : "—";
  const minutes = route ? Math.max(1, Math.round(route.meters * 60 / (state.speed * 1000))) : 0;
  ui.time.textContent = formatTime(minutes);
  const totals = profile && heightTotals(profile);
  ui.ascent.textContent = profile ? `≈ +${totals.up} ${t("m")}` : "—";
  ui.descent.textContent = profile ? `≈ −${totals.down} ${t("m")}` : "—";
  ui.range.textContent = profile ? `${number.format(Math.min(...profile))}–${number.format(Math.max(...profile))} ${t("m")}` : "";
  ui.chart.hidden = !profile;
  ui.profile.hidden = !route;
  if (route?.loadingProfile) ui.range.textContent = t("elevation");
  else if (route && !profile) ui.range.textContent = t("noHeight");
  scheduleChart();
}

/** Форматирует длительность движения */
function formatTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const duration = [];
  if (hours) duration.push(hours + " " + t("h"));
  if (minutes % 60) duration.push(minutes % 60 + " " + t("min"));
  return duration.join(" ") || "—";
}

/** Для коротких треков показывает метры */
function formatDistance(meters) {
  if (meters < 1000) return Math.round(meters) + " " + t("m");
  return number.format(meters / 1000) + " " + t("km");
}

/** Рисует профиль с осями расстояния и высоты */
function drawChart() {
  const route = state.route;
  if (!route?.profile) return;
  const canvas = ui.chart;
  const {clientWidth: width, clientHeight: height} = canvas;
  if (!width || !height) return;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = width * dpi;
  canvas.height = height * dpi;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpi, dpi);
  const left = 43;
  const right = width - 8;
  const top = 8;
  const bottom = height - 19;
  const low = Math.min(...route.profile);
  const high = Math.max(...route.profile);
  const floor = low - 2;
  const ceiling = high + 2;
  ctx.font = '10px "Segoe UI", sans-serif';
  ctx.fillStyle = "#5e6b60";
  ctx.strokeStyle = "#e0e5db";
  for (let step = 0; step < 3; step++) {
    const y = top + (bottom - top) * step / 2;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(ceiling - (ceiling - floor) * step / 2)} ${t("m")}`, 0, y + 3);
  }
  ctx.textAlign = "left";
  ctx.fillText("0", left, height - 3);
  ctx.textAlign = "right";
  ctx.fillText(formatDistance(route.meters), right, height - 3);
  const points = route.profile.map((value, index) => ({
    x: left + (right - left) * index / (route.profile.length - 1),
    y: bottom - (bottom - top) * (value - floor) / (ceiling - floor)
  }));
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.lineTo(right, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  ctx.fillStyle = "#487d5028";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const total = route.distances.at(-1) || route.meters || 1;
  const step = total / Math.max(1, route.profile.length - 1);
  for (let i = 1; i < route.profile.length; i++) {
    const grade = (route.profile[i] - route.profile[i - 1]) / step * 100;
    ctx.strokeStyle = slopeColor(grade);
    ctx.beginPath();
    ctx.moveTo(points[i - 1].x, points[i - 1].y);
    ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
  }
}

/** Интерполирует высоту в исходных точках GPS трека */
function trackHeight(route, index) {
  return routeHeight(route, route.distances[index]).toFixed(1);
}

/** Скачивает GPS трек в выбранном формате без долгой блокировки */
async function download() {
  const route = state.route;
  if (!route) return;
  const kml = ui.format.value === "KML";
  const ext = kml ? "kml" : "gpx";
  const lines = [];
  for (let i = 0; i < route.track.length; i++) {
    if (i && i % 1000 === 0) await nextTask();
    if (state.route !== route) return;
    const [lon, lat] = route.track[i];
    const elevation = route.profile ? trackHeight(route, i) : null;
    lines.push(kml
      ? (elevation === null ? `${lon},${lat}` : `${lon},${lat},${elevation}`)
      : `<trkpt lat="${lat}" lon="${lon}">${elevation === null ? "" : `<ele>${elevation}</ele>`}</trkpt>`);
  }
  const name = t("heading") + " · " + t("brand");
  const mode = route.profile ? "absolute" : "clampToGround";
  const xml = kml
    ? `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>${name}</name><LineString><altitudeMode>${mode}</altitudeMode><coordinates>\n${lines.join("\n")}\n</coordinates></LineString></Placemark></kml>`
    : `<gpx version="1.1" creator="Tropomer" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n${lines.join("\n")}\n</trkseg></trk></gpx>`;
  const file = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n', xml], {
    type: kml ? "application/vnd.google-earth.kml+xml" : "application/gpx+xml"
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `tropomer.${ext}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}