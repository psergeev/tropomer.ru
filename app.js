"use strict";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const city = [59.95, 30.27];
const savedDateFormat = new Intl.DateTimeFormat(locale, {day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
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
  savedHighlightRenderer: null, savedHighlightLayer: null, savedHighlightLines: null, savedToken: 0,
  savedMemory: new Map(), savedPolylines: new Map(),
  pendingDelete: null, savedQueue: Promise.resolve(), openSavedToken: 0, routeEpoch: 0,
  viewTouched: false, arrowFrame: 0, labelToken: 0, listToken: 0, partsDrawn: [],
  markerItems: [], prefetchTimer: 0, exampleController: null, statusError: false,
  downloading: false, finishing: false, historyLimit: 100, persistedHistoryLimit: 20,
  snapControllers: new Set(), exampleMode: false, earlyEdit: false,
  earlySettings: {speed: false, interval: false, minutes: false, layer: false},
  focusSavedOnBuild: false, savedDirty: false,
  distanceLabelItems: [], clockLabelItems: [], labelBusy: false,
  clockFrame: 0, clockToken: 0, clockPending: false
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
  const map = L.map(ui.map, {zoomControl: false, doubleClickZoom: false, worldCopyJump: true, minZoom: 0, maxZoom: 19}).setView(city, 12);
  state.map = map;
  state.routeCanvas = L.canvas({padding: 0.1});
  for (const [name, zIndex] of [["officialRoutes", 350], ["officialLabels", 360], ["savedRoutes", 370], ["savedHighlight", 450]]) {
    const pane = map.createPane(name);
    pane.style.zIndex = String(zIndex);
    pane.style.pointerEvents = "none";
  }
  state.officialCanvas = L.canvas({pane: "officialRoutes", padding: 0.1});
  state.officialLayer = L.layerGroup().addTo(map);
  state.officialLabels = L.layerGroup().addTo(map);
  state.savedCanvas = L.canvas({pane: "savedRoutes", padding: 0.1});
  state.savedLayer = L.layerGroup().addTo(map);
  state.savedHighlightRenderer = L.svg({pane: "savedHighlight", padding: 0.1});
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
  const ensureTrails = value => {
    if (trailsLoaded[value]) return;
    trailsLoaded[value] = true;
    addTrails(value === "paths" ? paths : osmTrails, value === "paths").then(ok => {
      if (!ok) trailsLoaded[value] = false;
    });
  };
  const scheduleTrails = value => {
    const load = () => {
      if (ui.layer.value === value) ensureTrails(value);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(load, {timeout: 1500});
    else setTimeout(load, 400);
  };
  const useLayer = value => {
    activeLayer?.remove();
    activeLayer = layers[value];
    activeLayer.addTo(map);
    ui.map.classList.toggle("paths", value === "paths");
    if (ui["map-status"]?.textContent === t("noPaths")) {
      showStatus(state.route ? (state.route.profile ? t("more") : t("elevation"))
        : state.points.length ? t("next") : t("first"));
    }
    if (value === "paths" || value === "osm") scheduleTrails(value);
  };
  state.retryTrails = () => {
    if (ui.layer.value === "paths" || ui.layer.value === "osm") ensureTrails(ui.layer.value);
  };
  window.addEventListener("online", () => {
    state.retryTrails();
    loadOfficialRoutes();
  });
  ui.layer.onchange = () => {
    if (!state.viewReady) state.earlySettings.layer = true;
    state.revision++;
    state.savedDirty = true;
    useLayer(ui.layer.value);
    updateActionButtons();
    if (state.db) scheduleSave();
  };
  useLayer(ui.layer.value);
  updateLabelsSummary();
  state.setLayer = value => {
    if (!layers[value] || value === ui.layer.value) return;
    ui.layer.value = value;
    useLayer(value);
  };
  L.control.scale({imperial: false}).addTo(map);
  state.markers = L.layerGroup().addTo(map);
  state.line = L.layerGroup().addTo(map);
  state.labels = L.layerGroup().addTo(map);
  state.arrows = L.layerGroup().addTo(map);
  ui.minutes.onchange = ui.interval.onchange = event => {
    if (!state.viewReady) state.earlySettings[event.target.id === "minutes" ? "minutes" : "interval"] = true;
    state.revision++;
    state.savedDirty = true;
    updateLabelsSummary();
    scheduleLabels();
    updateActionButtons();
    scheduleSave();
  };
  ui.list.addEventListener("toggle", () => {
    if (ui.list.open) renderPointList();
    else {
      state.listToken++;
      ui.points.replaceChildren();
    }
  });
  map.on("moveend zoomend", scheduleLabels);
  map.on("moveend zoomend", scheduleArrows);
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
    const raw = map.mouseEventToLatLng(event).wrap();
    clearTimeout(state.prefetchTimer);
    state.prefetchTimer = setTimeout(() => {
      state.prefetchTimer = 0;
      if (state.points.length) prefetchPoint(raw);
    }, 100);
  });
  const cancelPointerPrefetch = () => {
    clearTimeout(state.prefetchTimer);
    state.prefetchTimer = 0;
  };
  ui.map.addEventListener("pointerup", cancelPointerPrefetch);
  ui.map.addEventListener("pointercancel", cancelPointerPrefetch);
  map.on("dragstart zoomstart", () => {
    cancelPointerPrefetch();
    cancelPrefetch();
    cancelExample();
    state.focusSavedOnBuild = false;
    state.touchedMap = true;
    state.viewTouched = true;
    state.fitPending = false;
  });
  ui["add-center"].onclick = () => addClickedPoint(map.getCenter().wrap());
  ui["zoom-in"].onclick = () => map.zoomIn();
  ui["zoom-out"].onclick = () => map.zoomOut();
  ui.locate.onclick = () => locate(true);
  ui.fit.onclick = () => {
    state.viewTouched = true;
    fitRoute();
  };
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
    loadOfficialRoutes();
    state.retryTrails();
    if (state.route) loadHeights(state.request.signal);
    else changePoints(state.points, false);
  };
  ui.speed.oninput = () => {
    if (!ui.speed.validity.valid) return;
    if (!state.viewReady) state.earlySettings.speed = true;
    state.revision++;
    state.savedDirty = true;
    state.speed = ui.speed.valueAsNumber;
    showRoute();
    scheduleClockLabels();
    scheduleSave();
  };
  ui.speed.onblur = () => { ui.speed.value = state.speed; };
  ui.collapse.onclick = () => {
    ui.body.hidden = !ui.body.hidden;
    ui.collapse.setAttribute("aria-expanded", String(!ui.body.hidden));
  };
  document.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]")) return;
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
  const wantExample = new URLSearchParams(location.search).has("example");
  let savedView = null;
  let viewApplied = false;
  let stored = null;
  try {
    stored = await openDraft();
    if (stored.view && Number.isFinite(stored.view.lat) && Number.isFinite(stored.view.lng) &&
      Number.isFinite(stored.view.zoom)) savedView = stored.view;
  } catch {
    ui.storage.textContent = t("unsaved");
    ui.storage.className = "error";
  }
  if (state.db) {
    try {
      state.savedRoutes = await readSavedRoutes();
    } catch {
      state.savedRoutes = [];
      ui.storage.textContent = t("unsaved");
      ui.storage.className = "error";
    }
  }
  const saved = stored?.draft;
  if (wantExample) {
    state.exampleMode = true;
    state.viewReady = true;
    renderSavedRoutes();
    drawSavedRoutes();
    loadExample();
    return;
  }
  if (!state.earlyEdit && saved) state.savedId = saved.savedId || null;
  renderSavedRoutes();
  drawSavedRoutes();
  if (state.earlyEdit) {
    state.viewReady = true;
    if (!savedView || state.viewTouched) {
      rememberView();
      saveView();
    }
    save();
    return;
  }
  if (saved) {
    if (!state.earlySettings.speed) {
      state.speed = saved.speed;
      ui.speed.value = state.speed;
    }
    const restore = list => list.map(point => L.latLng(point));
    const points = restore(saved.points || []);
    state.history = (saved.history || []).slice(-state.historyLimit).map(restore);
    state.future = (saved.future || []).slice(-state.historyLimit).map(restore);
    const current = saved.version === draftVersion;
    state.segments = current ? saved.segments || new Map() : new Map();
    state.profiles = current ? saved.profiles || new Map() : new Map();
    state.elevations = current ? saved.elevations || new Map() : new Map();
    const restored = current && saved.route?.key && routeMatches(saved.route, points) ? saved.route : null;
    if (saved.interval && !state.earlySettings.interval) ui.interval.value = saved.interval;
    if (saved.minutes && !state.earlySettings.minutes) ui.minutes.value = saved.minutes;
    if (saved.layer && saved.layer !== ui.layer.value && !state.earlySettings.layer) state.setLayer(saved.layer);
    updateLabelsSummary();
    const restoredDirty = saved.savedId ? saved.savedDirty !== false : points.length > 0;
    if (savedView && !state.viewTouched) {
      state.view = savedView;
      map.setView([savedView.lat, savedView.lng], savedView.zoom, {animate: false});
      viewApplied = true;
    }
    changePoints(points, false, restored, restoredDirty);
    updateActionButtons();
    if (!savedView && !state.viewTouched) fitRoute();
    state.fitPending = !savedView && !state.viewTouched && !state.route?.profile;
    if (points.length) {
      state.viewReady = true;
      if (state.viewTouched) {
        rememberView();
        saveView();
      }
      return;
    }
    state.touchedMap = state.touchedMap || Boolean(savedView) || state.viewTouched;
  }
  if (savedView && !viewApplied && !state.viewTouched) {
    state.view = savedView;
    map.setView([savedView.lat, savedView.lng], savedView.zoom, {animate: false});
    state.touchedMap = true;
  }
  state.viewReady = true;
  if (state.viewTouched) {
    rememberView();
    saveView();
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
    state.officialLayer.clearLayers();
    state.officialLabels.clearLayers();
    let index = 0;
    while (index < routes.length) {
      const deadline = performance.now() + 4;
      while (index < routes.length && performance.now() < deadline) {
        const route = routes[index++];
        const color = /^#[0-9a-f]{3,8}$/i.test(route.color || "") ? route.color : "#8b5fbf";
        for (const path of route.paths || []) {
          L.polyline(path, {
            renderer: state.officialCanvas, color, weight: 2.4, opacity: .88,
            dashArray: "2 5", lineCap: "round", lineJoin: "round", interactive: false
          }).addTo(state.officialLayer);
        }
        for (const point of route.labels || []) {
          const icon = L.divIcon({
            className: "official-route-label",
            html: `<span title="${escapeHtml(route.name)}" style="--route-color:${color}">${escapeHtml(route.name)}</span>`,
            iconSize: [1, 1], iconAnchor: [0, 0]
          });
          L.marker(point, {
            icon, interactive: false, keyboard: false, pane: "officialLabels", zIndexOffset: -3000
          }).addTo(state.officialLabels);
        }
      }
      if (index < routes.length) await nextTask();
    }
    state.officialLoaded = true;
  } catch {
    // Без слоя официальных маршрутов карта и редактор работают как обычно;
    // после восстановления сети слой можно загрузить повторно
  } finally {
    state.officialLoading = false;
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
    return true;
  } catch {
    if (ui.layer.value === "paths" || ui.layer.value === "osm") showStatus(t("noPaths"), true);
    return false;
  }
}

/** Открывает базу браузера и читает черновик и вид карты */
function openDraft() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tropomer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("routes");
    request.onerror = reject;
    request.onblocked = () => reject(new Error("blocked"));
    request.onsuccess = () => {
      state.db = request.result;
      state.db.onversionchange = () => {
        state.db.close();
        state.db = null;
        showStatus(t("unsaved"), true);
      };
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
  if (state.exampleMode || !state.db || !state.view) return;
  try {
    state.db.transaction("routes", "readwrite").objectStore("routes").put(state.view, "view");
  } catch {}
}

/** Упрощает трек для тонкой линии сохранённого маршрута */
async function outlineFromTrack(track) {
  if (!Array.isArray(track) || track.length < 2) return [];
  if (track.length <= 2) return track.map(([lon, lat]) => [Number(lat.toFixed(5)), Number(lon.toFixed(5))]);
  let latSum = 0;
  for (let i = 0; i < track.length; i++) latSum += track[i][1];
  const lat0 = latSum / track.length;
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180);
  const xy = new Array(track.length);
  let deadline = performance.now() + 4;
  for (let i = 0; i < track.length; i++) {
    const [lon, lat] = track[i];
    xy[i] = [lon * kx, lat * 111320];
    if ((i & 4095) === 4095 && performance.now() > deadline) {
      await nextTask();
      deadline = performance.now() + 4;
    }
  }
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
      if ((i & 2047) === 0 && performance.now() > deadline) {
        await nextTask();
        deadline = performance.now() + 4;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([first, best], [best, last]);
    }
    if (performance.now() > deadline) {
      await nextTask();
      deadline = performance.now() + 4;
    }
  }
  const outline = [];
  for (let i = 0; i < track.length; i++) {
    if (keep[i]) outline.push([Number(track[i][1].toFixed(5)), Number(track[i][0].toFixed(5))]);
    if ((i & 4095) === 4095 && performance.now() > deadline) {
      await nextTask();
      deadline = performance.now() + 4;
    }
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
async function savedSummary(record) {
  return {
    savedId: record.savedId,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    speed: record.speed,
    meters: Number(record.route?.meters ?? record.meters) || 0,
    color: record.color || null,
    path: Array.isArray(record.path) ? record.path : await outlineFromTrack(record.route?.track)
  };
}

/** Отбирает только кэши, относящиеся к точкам сохраняемого маршрута */
function routeCaches(points, segments, profiles, elevations) {
  const keys = points.map(pointKey);
  const resultSegments = new Map();
  const resultElevations = new Map();
  const resultProfiles = new Map();
  for (let i = 1; i < keys.length; i++) {
    const pair = [keys[i - 1] + "|" + keys[i], keys[i] + "|" + keys[i - 1]];
    for (const key of pair) {
      if (segments.has(key)) resultSegments.set(key, segments.get(key));
      if (elevations.has(key)) resultElevations.set(key, elevations.get(key));
    }
  }
  const key = keys.join("|");
  const reverse = [...keys].reverse().join("|");
  if (profiles.has(key)) resultProfiles.set(key, profiles.get(key));
  if (profiles.has(reverse)) resultProfiles.set(reverse, profiles.get(reverse));
  return {segments: resultSegments, profiles: resultProfiles, elevations: resultElevations};
}

/** Подсвечивает сохранённый маршрут на карте при наведении на строку */
function highlightSavedRoute(savedId) {
  const route = state.savedRoutes.find(item => item.savedId === savedId);
  if (!route?.path?.length || !state.savedHighlightRenderer) {
    clearSavedHighlight();
    return;
  }
  if (!state.savedHighlightLines) {
    const style = {renderer: state.savedHighlightRenderer, interactive: false, lineCap: "round", lineJoin: "round"};
    state.savedHighlightLines = [
      L.polyline([], {...style, color: "#fffdf2", weight: 6.5, opacity: .9}),
      L.polyline([], {...style, color: savedColors[0], weight: 3.8, opacity: 1})
    ];
  }
  const [casing, line] = state.savedHighlightLines;
  casing.setLatLngs(route.path);
  line.setLatLngs(route.path);
  line.setStyle({color: route.color || savedColors[0]});
  if (!state.savedHighlightLayer.hasLayer(casing)) {
    casing.addTo(state.savedHighlightLayer);
    line.addTo(state.savedHighlightLayer);
  }
}

/** Убирает подсветку сохранённого маршрута */
function clearSavedHighlight() {
  if (!state.savedHighlightLayer) return;
  if (state.savedHighlightLines) {
    for (const line of state.savedHighlightLines) state.savedHighlightLayer.removeLayer(line);
  } else {
    state.savedHighlightLayer.clearLayers();
  }
}

/** Рисует сохранённые маршруты простыми линиями без подписей и маркеров */
function drawSavedRoutes() {
  const token = ++state.savedToken;
  clearSavedHighlight();
  if (!state.savedCanvas || !state.savedLayer) return;
  const routes = state.savedRoutes.filter(item => Array.isArray(item.path) && item.path.length >= 2);
  const active = new Set(routes.map(item => item.savedId));
  for (const [savedId, polyline] of state.savedPolylines) {
    if (active.has(savedId)) continue;
    state.savedLayer.removeLayer(polyline);
    state.savedPolylines.delete(savedId);
  }
  const work = [];
  for (const route of routes) {
    const color = route.color || savedColors[0];
    const existing = state.savedPolylines.get(route.savedId);
    if (!existing) {
      work.push({route, color});
    } else if (existing._savedPath !== route.path || existing.options.color !== color) {
      work.push({route, color, polyline: existing});
    }
  }
  if (!work.length) return;
  const draw = async () => {
    let index = 0;
    while (index < work.length) {
      if (token !== state.savedToken) return;
      const deadline = performance.now() + 4;
      while (index < work.length && performance.now() < deadline) {
        if (token !== state.savedToken) return;
        const item = work[index++];
        if (item.polyline) {
          item.polyline.setStyle({color: item.color});
          item.polyline.setLatLngs(item.route.path);
          item.polyline._savedPath = item.route.path;
        } else {
          const polyline = L.polyline(item.route.path, {
            renderer: state.savedCanvas, color: item.color, weight: 3, opacity: .78,
            interactive: false, lineCap: "round", lineJoin: "round"
          }).addTo(state.savedLayer);
          polyline._savedPath = item.route.path;
          state.savedPolylines.set(item.route.savedId, polyline);
        }
      }
      if (index < work.length) await nextTask();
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
      const raw = Array.isArray(list.result?.items) ? list.result.items : null;
      const existing = raw ? raw.filter(Boolean) : null;
      if (existing && existing.every(item => Array.isArray(item.path))) {
        const items = [...existing].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        if (ensureSavedColors(items) || items.length !== raw.length) {
          try {
            state.db.transaction("routes", "readwrite").objectStore("routes").put({items}, "saved-list");
          } catch {}
        }
        resolve(items);
        return;
      }
      const all = store.getAll(IDBKeyRange.bound("saved:", "saved:\uffff"));
      all.onerror = () => reject(all.error);
      all.onsuccess = () => {
        (async () => {
          const records = (all.result || []).filter(item => item?.kind === "saved");
          const source = records.length ? records : existing || [];
          const items = [];
          let deadline = performance.now() + 4;
          for (let i = 0; i < source.length; i++) {
            items.push(await savedSummary(source[i]));
            if (performance.now() > deadline) {
              await nextTask();
              deadline = performance.now() + 4;
            }
          }
          items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          ensureSavedColors(items);
          if (records.length) {
            try {
              state.db.transaction("routes", "readwrite").objectStore("routes").put({items}, "saved-list");
            } catch {}
          }
          resolve(items);
        })().catch(reject);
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
  return savedDateFormat.format(date);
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
  const list = ui["saved-list"];
  const activeElement = document.activeElement;
  const activeRow = activeElement?.closest?.("#saved-list .saved-row");
  const focusId = activeRow?.dataset.savedId || "";
  const focusPart = activeElement?.closest?.(".saved-remove") ? "remove" : activeElement?.closest?.(".saved-open") ? "open" : "";
  const focusIndex = activeRow ? [...list.children].indexOf(activeRow) : -1;
  clearSavedHighlight();
  ui["saved-count"].textContent = String(state.savedRoutes.length);
  if (!state.savedRoutes.length) {
    const empty = document.createElement("li");
    empty.className = "saved-empty";
    empty.textContent = t("noSaved");
    list.replaceChildren(empty);
    if (focusId && focusPart) ui.saved.querySelector("summary")?.focus({preventScroll: true});
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const record of state.savedRoutes) {
    const row = document.createElement("li");
    row.dataset.savedId = record.savedId;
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
    remove.title = t("removeRoute");
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg>';
    remove.setAttribute("aria-label", t("removeRoute") + ": " + savedRouteTitle(record));
    remove.onclick = () => askDeleteSavedRoute(record.savedId);
    row.append(open, remove);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  if (focusId && focusPart) {
    let row = [...list.children].find(item => item.dataset.savedId === focusId);
    if (!row && focusIndex >= 0) row = list.children[Math.min(focusIndex, list.children.length - 1)];
    const target = row?.querySelector(focusPart === "remove" ? ".saved-remove" : ".saved-open") ||
      row?.querySelector(".saved-open") || ui.saved.querySelector("summary");
    target?.focus({preventScroll: true});
  }
}

/** Выполняет операции со списком сохранённых строго по очереди */
function queueSaved(task) {
  const run = state.savedQueue.then(task, task);
  state.savedQueue = run.then(() => {}, () => {});
  return run;
}

/** Сохраняет текущий маршрут или обновляет уже сохранённый */
function saveRoute(internal = false) {
  if (state.finishing && !internal) return Promise.resolve(false);
  if (!state.route || state.points.length < 2) return Promise.resolve(false);
  return queueSaved(async () => {
    await nextTask();
    if (!state.route || state.points.length < 2) return false;
    const epoch = state.routeEpoch;
    const existing = state.savedRoutes.find(item => item.savedId === state.savedId);
    const savedId = existing ? existing.savedId : Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let name = existing?.name || formatRouteName();
    if (!existing) {
      const taken = new Set(state.savedRoutes
        .flatMap(item => [item.name, savedRouteTitle(item)])
        .filter(Boolean));
      const base = name;
      let number = 2;
      while (taken.has(name)) name = base + " (" + number++ + ")";
    }
    const route = {...state.route, loadingProfile: false};
    const color = existing?.color || pickSavedColor(state.savedRoutes);
    const points = state.points.map(point => [point.lat, point.lng]);
    const caches = routeCaches(state.points, state.segments, state.profiles, state.elevations);
    const segments = caches.segments;
    const profiles = caches.profiles;
    const elevations = caches.elevations;
    const speed = state.speed;
    const layer = ui.layer.value;
    const interval = ui.interval.value;
    const minutes = ui.minutes.value;
    const path = await outlineFromTrack(route?.track);
    const record = {
      kind: "saved", version: draftVersion, savedId, name,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
      points, speed, route, color, path,
      segments, profiles, elevations,
      layer, interval, minutes
    };
    const summary = await savedSummary(record);
    const savedRoutes = (existing
      ? state.savedRoutes.map(item => item.savedId === savedId ? summary : item)
      : [summary, ...state.savedRoutes]
    ).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    try {
      if (state.db) await writeSavedRoute(record, savedRoutes);
      else {
        state.savedMemory.set(savedId, record);
        ui.storage.textContent = t("savedMemory");
        ui.storage.className = "";
      }
    } catch {
      showStatus(t("saveFailed"), true);
      ui.storage.textContent = t("saveFailed");
      ui.storage.className = "error";
      return false;
    }
    state.savedRoutes = savedRoutes;
    ui.saved.open = true;
    if (state.routeEpoch === epoch) {
      state.savedId = savedId;
      state.savedDirty = false;
      save();
    }
    updateActionButtons();
    renderSavedRoutes();
    drawSavedRoutes();
    return true;
  });
}

/** Сохраняет маршрут и освобождает карту для нового */
async function finishRoute() {
  if (state.finishing || !state.route || state.points.length < 2) return;
  cancelSnaps();
  state.finishing = true;
  ui.finish.disabled = true;
  ui.save.disabled = true;
  let saved = false;
  try {
    saved = await saveRoute(true);
  } catch {
    saved = false;
  } finally {
    state.finishing = false;
  }
  if (!saved) {
    showRoute();
    return;
  }
  cancelSnaps();
  state.routeEpoch++;
  state.openSavedToken++;
  state.savedId = null;
  state.history.length = 0;
  state.future.length = 0;
  changePoints([], false, null, false);
  updateActionButtons();
  renderSavedRoutes();
  showStatus(t("routeFinished"));
}

/** Очищает текущую карту для нового маршрута */
function clearRoute() {
  if (state.finishing) return;
  cancelSnaps();
  state.routeEpoch++;
  state.openSavedToken++;
  state.savedId = null;
  state.history.length = 0;
  state.future.length = 0;
  changePoints([], false, null, false);
  updateActionButtons();
  renderSavedRoutes();
}

/** Открывает сохранённый маршрут */
async function openSavedRoute(savedId) {
  if (state.finishing) return;
  if (!state.savedRoutes.some(item => item.savedId === savedId)) return;
  const token = ++state.openSavedToken;
  try {
    await state.savedQueue;
  } catch {}
  if (token !== state.openSavedToken) return;
  if (!state.savedRoutes.some(item => item.savedId === savedId)) return;
  let record = null;
  try {
    record = state.db ? await readSavedRoute(savedId) : state.savedMemory.get(savedId) || null;
  } catch {
    if (token === state.openSavedToken) showStatus(t("openFailed"), true);
    return;
  }
  if (token !== state.openSavedToken) return;
  if (!record) {
    showStatus(t("openFailed"), true);
    return;
  }
  cancelSnaps();
  state.routeEpoch++;
  state.savedId = record.savedId;
  state.speed = record.speed || 4;
  ui.speed.value = state.speed;
  if (record.interval) ui.interval.value = record.interval;
  if (record.minutes) ui.minutes.value = record.minutes;
  updateLabelsSummary();
  if (record.layer && record.layer !== ui.layer.value) state.setLayer(record.layer);
  const restore = list => (list || []).map(point => L.latLng(point));
  const points = restore(record.points);
  const current = record.version === draftVersion;
  state.history = [];
  state.future = [];
  state.segments = current ? new Map(record.segments || []) : new Map();
  state.profiles = current ? new Map(record.profiles || []) : new Map();
  state.elevations = current ? new Map(record.elevations || []) : new Map();
  const restored = current && record.route?.key && routeMatches(record.route, points) ? record.route : null;
  changePoints(points, false, restored, false);
  state.fitPending = false;
  updateActionButtons();
  focusCurrentRoute();
  state.focusSavedOnBuild = !state.route;
  renderSavedRoutes();
}

/** Спрашивает подтверждение перед удалением сохранённого маршрута */
function askDeleteSavedRoute(savedId) {
  const record = state.savedRoutes.find(item => item.savedId === savedId);
  if (!record) return;
  const dialog = ui["confirm-delete"];
  if (dialog.open) return;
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
function deleteSavedRoute(savedId) {
  return queueSaved(async () => {
    if (!state.savedRoutes.some(item => item.savedId === savedId)) return;
    await nextTask();
    if (!state.savedRoutes.some(item => item.savedId === savedId)) return;
    const active = state.savedId === savedId;
    const current = state.savedRoutes.filter(item => item.savedId !== savedId);
    try {
      if (state.db) await deleteSavedRecord(savedId, current);
      else state.savedMemory.delete(savedId);
    } catch {
      showStatus(t("deleteFailed"), true);
      return;
    }
    state.savedRoutes = current;
    if (active) {
      cancelSnaps();
      state.routeEpoch++;
      state.savedId = null;
      state.history.length = 0;
      state.future.length = 0;
      changePoints([], false, null, false);
      updateActionButtons();
    }
    renderSavedRoutes();
    drawSavedRoutes();
  });
}

const stateKeyCache = new WeakMap();

/** Ключи точек и участков состояния с кэшированием по массиву */
function stateKeys(points) {
  if (!points?.length) return null;
  const cached = stateKeyCache.get(points);
  if (cached) return cached;
  const keys = new Array(points.length);
  for (let i = 0; i < points.length; i++) keys[i] = pointKey(points[i]);
  const reverse = [...keys].reverse();
  const segments = [];
  for (let i = 1; i < keys.length; i++) {
    segments.push(keys[i - 1] + "|" + keys[i], keys[i] + "|" + keys[i - 1]);
  }
  const entry = {key: keys.join("|"), reverseKey: reverse.join("|"), segments};
  stateKeyCache.set(points, entry);
  return entry;
}

/** Убирает из кэша участки, которых нет в текущей истории */
function pruneCache() {
  const states = [state.points, ...state.history, ...state.future];
  const segments = new Set();
  const routes = new Set();
  for (const points of states) {
    const info = stateKeys(points);
    if (!info) continue;
    routes.add(info.key);
    routes.add(info.reverseKey);
    for (const key of info.segments) segments.add(key);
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
  if (state.exampleMode) return;
  const id = ++state.saveId;
  const points = state.points.map(point => [point.lat, point.lng]);
  const canUndo = state.history.length > 0;
  const clearedKey = canUndo ? "clearedUndo" : "cleared";
  if (!state.db) {
    const key = points.length ? (state.savedMemory.size ? "savedMemory" : "unsaved") : clearedKey;
    ui.storage.textContent = t(key);
    ui.storage.className = key === "unsaved" ? "error" : "";
    return;
  }
  pruneCache();
  const finish = key => {
    if (id !== state.saveId) return;
    ui.storage.textContent = t(key);
    ui.storage.className = key === "unsaved" ? "error" : "";
  };
  finish("saving");
  try {
    const transaction = state.db.transaction("routes", "readwrite");
    transaction.oncomplete = () => finish(points.length ? "saved" : clearedKey);
    transaction.onabort = () => finish("unsaved");
    transaction.onerror = () => finish("unsaved");
    const store = transaction.objectStore("routes");
    const history = state.history.slice(-state.persistedHistoryLimit);
    const future = state.future.slice(-state.persistedHistoryLimit);
    store.put({
      version: draftVersion, savedId: state.savedId, savedDirty: state.savedDirty,
      points, speed: state.speed,
      route: state.route ? {...state.route, loadingProfile: false} : null,
      segments: state.segments, profiles: state.profiles, elevations: state.elevations,
      history, future, layer: ui.layer.value,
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

/** Перерисовывает подписи в следующем кадре */
function scheduleLabels() {
  if (state.labelFrame) return;
  state.labelFrame = requestAnimationFrame(() => {
    state.labelFrame = 0;
    drawLabels();
  });
}

/** Пересчитывает только временные подписи при смене скорости */
function scheduleClockLabels() {
  if (state.clockFrame) return;
  state.clockFrame = requestAnimationFrame(() => {
    state.clockFrame = 0;
    updateClockLabels();
  });
}

/** Показывает в сводке раздела, включены ли временные метки */
function updateLabelsSummary() {
  const target = ui["labels-summary"];
  if (!target) return;
  const option = ui.minutes.selectedOptions[0];
  target.textContent = " · " + t("labelTime") + ": " + (option ? option.textContent : "");
}

/** Полностью очищает подписи и отменяет их отрисовку */
function clearLabels() {
  state.labels.clearLayers();
  state.distanceLabelItems = [];
  state.clockLabelItems = [];
  state.labelToken++;
  state.clockToken++;
  state.labelBusy = false;
  state.clockPending = false;
}

/** Перерисовывает стрелки направления в следующем кадре */
function scheduleArrows() {
  if (state.arrowFrame) return;
  state.arrowFrame = requestAnimationFrame(() => {
    state.arrowFrame = 0;
    drawArrows();
  });
}

/** Возвращает предыдущее или следующее состояние точек */
function step(from, to) {
  if (state.finishing || !from.length) return;
  pushHistory(to, state.points);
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
    if (manual || !state.touchedMap) {
      if (manual) state.viewTouched = true;
      state.map.setView(point, 14);
    }
    if (ui["map-status"].textContent === t("noLocation")) {
      showStatus(state.route ? t("more") : state.points.length ? t("next") : t("first"));
    }
  }, fail, {timeout: 7000, maximumAge: 60000});
}

/** Меняет подпись поверх карты */
function showStatus(message, error = false, retry = false) {
  const status = ui["map-status"];
  state.statusError = error;
  status.textContent = message;
  status.title = message;
  status.classList.toggle("error", error);
  status.classList.toggle("busy", message.includes("…"));
  ui.retry.hidden = !retry;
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

/** Проверяет наличие готового участка без копирования трека */
function hasSegment(start, end) {
  const first = pointKey(start);
  const last = pointKey(end);
  return state.segments.has(first + "|" + last) || state.segments.has(last + "|" + first);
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

/** Отменяет загрузку примера, если пользователь начал своё действие */
function cancelExample() {
  if (!state.exampleController) return;
  state.exampleController.abort();
  state.exampleController = null;
  if (ui["map-status"].textContent === t("snapping")) {
    showStatus(state.route ? t("more") : state.points.length ? t("next") : t("first"));
  }
}

/** Отменяет все фоновые притягивания точек */
function cancelSnaps() {
  for (const controller of state.snapControllers) controller.abort();
  state.snapControllers.clear();
}

/** Добавляет состояние в стек отмены с ограничением глубины */
function pushHistory(list, points) {
  list.push(points);
  const limit = state.historyLimit;
  if (list.length > limit) list.splice(0, list.length - limit);
}

/** Заменяет точку во всех состояниях, сохраняя отмену согласованной */
function replacePointRefs(from, to) {
  let changed = false;
  const replaceIn = points => {
    if (!points?.length) return;
    let hit = false;
    for (let i = 0; i < points.length; i++) {
      if (points[i] === from) {
        points[i] = to;
        hit = true;
      }
    }
    if (hit) {
      stateKeyCache.delete(points);
      changed = true;
    }
  };
  replaceIn(state.points);
  for (const points of state.history) replaceIn(points);
  for (const points of state.future) replaceIn(points);
  return changed;
}

/** Убирает подряд идущие почти совпавшие точки */
function dedupePoints(points) {
  if (points.length < 2) return points;
  const result = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (points[i].distanceTo(result[result.length - 1]) >= 1) result.push(points[i]);
  }
  return result.length === points.length ? points : result;
}

/** Нормализует текущие точки и снимки истории */
function normalizePointSets() {
  const cleaned = dedupePoints(state.points);
  let changed = false;
  if (cleaned !== state.points) {
    state.points = cleaned;
    changed = true;
  }
  for (const list of [state.history, state.future]) {
    for (let i = 0; i < list.length; i++) {
      const points = list[i];
      const next = dedupePoints(points);
      if (next !== points) {
        points.length = 0;
        points.push(...next);
        stateKeyCache.delete(points);
        changed = true;
      }
    }
  }
  return changed;
}

/** Заново собирает маршрут по текущим точкам после притягивания */
function restartRouteBuild() {
  if (state.finishing) return;
  state.request?.abort();
  clearTimeout(state.heightTimer);
  state.request = new AbortController();
  const signal = state.request.signal;
  state.route = null;
  clearLabels();
  state.arrows.clearLayers();
  resetLine();
  const points = state.points;
  if (points.length < 2) {
    showPoints();
    showRoute();
    showStatus(t(points.length ? "next" : "first"));
    scheduleSave(120);
    return;
  }
  const parts = points.slice(1).map((end, index) => ({
    start: points[index], end, segment: segmentBetween(points[index], end)
  }));
  showParts(parts);
  showPoints();
  showRoute();
  showStatus(t("routing"));
  scheduleSave(120);
  buildRoute(points, signal);
}

/** Открывает пример и притягивает его точки к тропам */
async function loadExample() {
  cancelExample();
  cancelSnaps();
  const controller = new AbortController();
  state.exampleController = controller;
  showStatus(t("snapping"));
  let points;
  try {
    points = await Promise.all(example.map(([lat, lng]) => snapPoint(L.latLng(lat, lng), controller.signal)));
  } catch {
    if (state.exampleController === controller) state.exampleController = null;
    return;
  }
  if (state.exampleController !== controller || controller.signal.aborted) return;
  state.exampleController = null;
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
  if (state.finishing || state.points.at(-1)?.distanceTo(raw) < 3) return;
  state.focusSavedOnBuild = false;
  state.savedDirty = true;
  state.earlyEdit = true;
  state.revision++;
  state.openSavedToken++;
  cancelExample();
  const prefetch = state.prefetch;
  const matches = prefetch && prefetch.raw === pointKey(raw);
  let snapped = null;
  let snapPromise = null;
  let snapController = null;
  if (matches) {
    state.prefetch = null;
    snapped = prefetch.snapped;
    if (!snapped) {
      snapPromise = prefetch.snap;
      snapController = prefetch.controller;
    }
  } else {
    cancelPrefetch();
  }
  if (snapped) {
    addPoint(snapped);
    prefetch.controller.abort();
    return;
  }
  if (!snapController) snapController = new AbortController();
  state.snapControllers.add(snapController);
  ui.retry.hidden = true;
  state.touchedMap = true;
  state.fitPending = false;
  pushHistory(state.history, state.points);
  state.future.length = 0;
  state.request?.abort();
  clearTimeout(state.heightTimer);
  const points = [...state.points, raw];
  state.points = points;
  state.route = null;
  state.request = new AbortController();
  clearLabels();
  state.arrows.clearLayers();
  resetLine();
  const parts = points.slice(1).map((end, index) => ({
    start: points[index], end, segment: segmentBetween(points[index], end)
  }));
  showParts(parts);
  showPoints();
  showRoute();
  scheduleSave(120);
  showStatus(t("snapping"));
  const finish = point => {
    state.snapControllers.delete(snapController);
    if (snapController.signal.aborted) return;
    const hadPoint = state.points.includes(raw);
    const finalPoint = point?.distanceTo ? point : raw;
    if (!finalPoint.equals(raw)) replacePointRefs(raw, finalPoint);
    normalizePointSets();
    if (!hadPoint) {
      if (snapController === prefetch?.controller) prefetch.controller.abort();
      scheduleSave(120);
      return;
    }
    if (state.points.length < 2) {
      showPoints();
      showRoute();
      showStatus(t("next"));
      scheduleSave(120);
      if (snapController === prefetch?.controller) prefetch.controller.abort();
      return;
    }
    restartRouteBuild();
    if (snapController === prefetch?.controller) prefetch.controller.abort();
  };
  const snapping = snapPromise || snapPoint(raw, snapController.signal);
  snapping.then(finish).catch(() => {
    state.snapControllers.delete(snapController);
    if (!snapController.signal.aborted) finish(raw);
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
    if (start.distanceTo(snapped) < 3 || hasSegment(start, snapped)) return;
    fetchSegment(start, snapped, controller.signal).catch(() => {});
  }).catch(() => {});
  state.prefetch = prefetch;
}

/** Меняет набор точек без повторной прокладки готовых участков */
function changePoints(points, remember = true, restored = null, dirty = true) {
  if (state.finishing) return;
  state.focusSavedOnBuild = false;
  state.savedDirty = dirty;
  state.openSavedToken++;
  cancelExample();
  ui.retry.hidden = true;
  state.touchedMap = true;
  state.fitPending = false;
  cancelPrefetch();
  points = dedupePoints(points);
  if (remember) {
    pushHistory(state.history, state.points);
    state.future.length = 0;
  }
  state.request?.abort();
  clearTimeout(state.heightTimer);
  state.points = points;
  normalizePointSets();
  points = state.points;
  state.route = routeMatches(restored, points) ? {...restored} : null;
  state.request = new AbortController();
  clearLabels();
  state.arrows.clearLayers();
  resetLine();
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
/** Рисует список точек только когда он раскрыт */
async function renderPointList() {
  const token = ++state.listToken;
  const active = document.activeElement;
  const removeButton = active?.closest?.("#points .point-remove");
  const focusIndex = removeButton ? Number(removeButton.closest("li")?.dataset.index) : -1;
  ui.points.replaceChildren();
  if (!ui.list.open) return;
  const points = state.points;
  const count = points.length;
  const closed = count > 2 && points[0].equals(points.at(-1));
  const fragment = document.createDocumentFragment();
  let index = 0;
  while (index < count && token === state.listToken) {
    const deadline = performance.now() + 4;
    while (index < count && performance.now() < deadline) {
      const point = points[index];
      const label = t(index === 0 ? "start" : index === count - 1 ? "end" : "point");
      const row = document.createElement("li");
      row.dataset.index = String(index);
      row.innerHTML = `<span class="number">${index + 1}</span><div><strong>${label}</strong><small>${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</small></div><button class="point-remove" title="${t("remove")}" aria-label="${t("remove")} ${index + 1}"><svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg></button>`;
      row.querySelector("button").onclick = () => changePoints(state.points.filter((_, position) => position !== index));
      fragment.append(row);
      index++;
    }
    if (index < count && token === state.listToken) await nextTask();
  }
  if (token !== state.listToken) return;
  ui.points.append(fragment);
  if (token !== state.listToken) return;
  if (focusIndex >= 0) {
    const rows = ui.points.children;
    const target = rows[Math.min(focusIndex, rows.length - 1)]?.querySelector(".point-remove");
    if (target) target.focus({preventScroll: true});
    else ui.list.querySelector("summary")?.focus();
  }
}

async function showPoints() {
  const token = ++state.pointsToken;
  const points = state.points;
  const count = points.length;
  const closed = count > 2 && points[0].equals(points.at(-1));
  const items = state.markerItems;
  while (items.length > count) {
    const item = items.pop();
    if (item?.marker) state.markers.removeLayer(item.marker);
  }
  if (items.length < count) items.length = count;
  let index = 0;
  let deadline = performance.now() + 4;
  while (index < count && token === state.pointsToken) {
    const point = points[index];
    const shared = closed && index === 0;
    const skipped = closed && index === count - 1;
    if (skipped) {
      const item = items[index];
      if (item?.marker) state.markers.removeLayer(item.marker);
      items[index] = null;
      index++;
      continue;
    }
    const label = t(index === 0 ? "start" : index === count - 1 ? "end" : "point");
    const last = index === count - 1 || shared;
    const className = ["marker", index === 0 ? "start" : index === count - 1 ? "finish" : "", last ? "last" : ""].filter(Boolean).join(" ");
    const title = shared
      ? t("start") + " / " + t("end") + (last ? " · " + t("lastPoint") : "")
      : last ? label + " · " + t("lastPoint") : label;
    let item = items[index];
    if (!item?.marker) {
      const icon = L.divIcon({className, html: "", iconSize: [28, 28], iconAnchor: [14, 14]});
      const pin = L.marker(point, {icon, draggable: true, title}).addTo(state.markers);
      pin.on("dragend", () => {
        const pinIndex = pin._pointIndex;
        if (pinIndex == null || pinIndex >= state.points.length) return;
        const moved = [...state.points];
        const latlng = pin.getLatLng().wrap();
        moved[pinIndex] = latlng;
        if (pin._sharedEnd) moved[moved.length - 1] = latlng;
        changePoints(moved);
      });
      pin._pointIndex = index;
      pin._sharedEnd = shared;
      item = {marker: pin, point, className, title};
      items[index] = item;
    } else {
      if (!item.point || !item.point.equals(point)) {
        item.marker.setLatLng(point);
        item.point = point;
      }
      if (item.className !== className || item.title !== title) {
        item.marker.setIcon(L.divIcon({className, html: "", iconSize: [28, 28], iconAnchor: [14, 14]}));
        const element = item.marker.getElement();
        if (element) element.title = title;
        item.className = className;
        item.title = title;
      }
      item.marker._pointIndex = index;
      item.marker._sharedEnd = shared;
    }
    index++;
    if (performance.now() > deadline) {
      await nextTask();
      if (token !== state.pointsToken) return;
      deadline = performance.now() + 4;
    }
  }
  if (token !== state.pointsToken) return;
  ui["point-count"].textContent = count;
  ui.fit.disabled = count === 0;
  ui.clear.disabled = count === 0;
  ui.undo.disabled = !state.history.length;
  ui.redo.disabled = !state.future.length;
  ui.reverse.disabled = count < 2;
  ui.loop.disabled = count < 2 || closed || points[0].distanceTo(points.at(-1)) < 3;
  renderPointList();
}

/** Центрирует карту на текущем маршруте, сохраняя установленный масштаб */
function focusCurrentRoute() {
  if (!state.map) return;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  const extend = (lat, lng) => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  };
  const track = state.route?.track;
  if (track?.length) {
    for (let i = 0; i < track.length; i++) extend(track[i][1], track[i][0]);
  } else {
    for (const point of state.points) extend(point.lat, point.lng);
  }
  if (!Number.isFinite(minLat)) return;
  state.map.setView([(minLat + maxLat) / 2, (minLng + maxLng) / 2], state.map.getZoom(), {animate: false});
  state.viewTouched = true;
  state.fitPending = false;
}

/** Помещает маршрут или его опорные точки в границы карты */
function fitRoute() {
  if (!state.points.length) return;
  state.map.invalidateSize({pan: false});
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  const extend = (lat, lng) => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  };
  for (const point of state.points) extend(point.lat, point.lng);
  const track = state.route?.track;
  if (track) {
    for (let i = 0; i < track.length; i++) extend(track[i][1], track[i][0]);
  }
  state.map.fitBounds([[minLat, minLng], [maxLat, maxLng]], {
    paddingTopLeft: [innerWidth > 700 ? 360 : 28, 40],
    paddingBottomRight: [65, 36], animate: false, maxZoom: 16
  });
}

/** Читает JSON с ограничением времени */
async function getJson(url, signal, timeout = 18000) {
  const controller = new AbortController();
  const abortError = () => signal?.reason ?? new DOMException("Aborted", "AbortError");
  if (signal?.aborted) throw abortError();
  const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), timeout);
  const onAbort = () => controller.abort(abortError());
  if (signal) signal.addEventListener("abort", onAbort, {once: true});
  try {
    const response = await fetch(url, {signal: controller.signal});
    if (!response.ok) {
      const error = new Error(String(response.status));
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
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
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  let entry = state.pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = {controller, waiters: new Set(), job: null};
    entry.job = requestSegment(start, end, controller.signal)
      .finally(() => { if (state.pending.get(key) === entry) state.pending.delete(key); });
    state.pending.set(key, entry);
  }
  const waiter = {};
  entry.waiters.add(waiter);
  return new Promise((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      entry.waiters.delete(waiter);
      if (!entry.waiters.size) {
        if (state.pending.get(key) === entry) state.pending.delete(key);
        entry.controller.abort();
      }
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    if (signal) signal.addEventListener("abort", onAbort, {once: true});
    entry.job.then(result => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      entry.waiters.delete(waiter);
      resolve(result);
    }, error => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      entry.waiters.delete(waiter);
      reject(error);
    });
  });
}

const distanceCache = new WeakMap();

/** Расстояние между координатами по сфере */
function distanceMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Накапливает длину для привязки высот и меток к линии */
function trackDistances(track) {
  const cached = distanceCache.get(track);
  if (cached) return cached;
  const distances = new Array(track.length);
  distances[0] = 0;
  for (let i = 1; i < track.length; i++) {
    const [lon, lat] = track[i];
    const [beforeLon, beforeLat] = track[i - 1];
    distances[i] = distances[i - 1] + distanceMeters(beforeLat, beforeLon, lat, lon);
  }
  distanceCache.set(track, distances);
  return distances;
}

/** Очищает линию текущего маршрута и кэш нарисованных частей */
function resetLine() {
  state.line?.clearLayers();
  state.partsDrawn = [];
}

/** Показывает готовые части отдельно от ожидающих и ошибочных */
function showParts(parts) {
  if (state.partsDrawn.length !== parts.length) {
    resetLine();
    state.partsDrawn = new Array(parts.length).fill(null);
  }
  let length = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const drawn = state.partsDrawn[i];
    if (part.segment) {
      const segment = part.segment;
      length += segment.meters;
      if (drawn?.mode === "done" && drawn.key === segment.key &&
        drawn.reversed === segment.reversed && drawn.track === segment.track) continue;
      if (drawn) for (const layer of drawn.layers) state.line.removeLayer(layer);
      state.partsDrawn[i] = {
        mode: "done", key: segment.key, reversed: segment.reversed, track: segment.track,
        layers: drawPart(segment.track)
      };
    } else {
      const mode = part.failed ? "failed" : "pending";
      if (drawn?.mode === mode && drawn.start === part.start && drawn.end === part.end) continue;
      if (drawn) for (const layer of drawn.layers) state.line.removeLayer(layer);
      const layer = L.polyline([part.start, part.end], {
        color: mode === "failed" ? "#a32618" : "#cf512f", dashArray: "5 7", interactive: false,
        renderer: state.routeCanvas
      }).addTo(state.line);
      state.partsDrawn[i] = {mode, start: part.start, end: part.end, layers: [layer]};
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
          if (!hasSegment(part.start, part.end)) await fetchSegment(part.start, part.end, signal);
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
      state.focusSavedOnBuild = false;
      showStatus(t("failedPart") + " " + (failed + 1) + "–" + (failed + 2) + ". " + t("noRoute"), true, true);
      return;
    }
  }
  const track = [];
  const distances = [];
  let meters = 0;
  let steps = 0;
  for (const {segment} of parts) {
    meters += segment.meters;
    for (const point of segment.track) {
      const last = track.at(-1);
      if (!last || point[0] !== last[0] || point[1] !== last[1]) {
        track.push(point);
        if (!last) distances.push(0);
        else distances.push(distances[distances.length - 1] + distanceMeters(last[1], last[0], point[1], point[0]));
      }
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
  distanceCache.set(track, distances);
  const keys = points.map(pointKey);
  const key = keys.join("|");
  const reverse = state.profiles.get([...keys].reverse().join("|"));
  const profile = state.profiles.get(key) || (reverse && [...reverse].reverse());
  state.route = {key, keys, track, distances, meters, profile, loadingProfile: !profile};
  drawRoute();
  scheduleLabels();
  showRoute();
  if (state.focusSavedOnBuild) {
    state.focusSavedOnBuild = false;
    focusCurrentRoute();
  }
  if (profile) keepRouteHeights(state.route, profile);
  save();
  if (profile) {
    showStatus(t("more"));
    return;
  }
  showStatus(t("elevation"));
  state.heightTimer = setTimeout(() => loadHeights(signal), 500);
}

const latlngCache = new WeakMap();

/** Преобразует координаты трека в пары Leaflet с кэшированием */
function latlngsFor(track) {
  const cached = latlngCache.get(track);
  if (cached) return cached;
  const latlngs = new Array(track.length);
  for (let i = 0; i < track.length; i++) latlngs[i] = [track[i][1], track[i][0]];
  latlngCache.set(track, latlngs);
  return latlngs;
}

/** Рисует трек тонкой двойной линией с красными краями */
function drawPart(track) {
  const latlngs = latlngsFor(track);
  const style = {interactive: false, lineCap: "round", lineJoin: "round", renderer: state.routeCanvas};
  const edge = L.polyline(latlngs, {...style, color: "#d34a33", weight: 5.6}).addTo(state.line);
  const center = L.polyline(latlngs, {...style, color: "#fff8ea", weight: 2.4}).addTo(state.line);
  return [edge, center];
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
  resetLine();
  if (!route) return;
  if (!ui.profile.open || !route.profile) {
    drawPart(route.track);
    return;
  }
  drawSlopeRoute(route, token);
}

/** Собирает и рисует цветные участки без долгой блокировки кадра */
async function drawSlopeRoute(route, token) {
  const runs = new Map();
  let group = null;
  const finishGroup = () => {
    if (!group) return;
    let rings = runs.get(group.color);
    if (!rings) {
      rings = [];
      runs.set(group.color, rings);
    }
    rings.push(group.points);
    group = null;
  };
  let index = 1;
  while (index < route.track.length && token === state.routeToken && state.route === route) {
    const deadline = performance.now() + 4;
    while (index < route.track.length && performance.now() < deadline) {
      const start = route.distances[index - 1];
      const end = route.distances[index];
      if (end > start) {
        const color = slopeColor(routeGrade(route, (start + end) / 2));
        if (!group || group.color !== color) {
          finishGroup();
          group = {color, points: [route.track[index - 1], route.track[index]]};
        } else {
          group.points.push(route.track[index]);
        }
      }
      index++;
    }
    if (index < route.track.length && token === state.routeToken && state.route === route) await nextTask();
  }
  if (token !== state.routeToken || state.route !== route) return;
  finishGroup();
  const style = {interactive: false, lineCap: "round", lineJoin: "round", renderer: state.routeCanvas};
  let deadline = performance.now() + 4;
  for (const [color, rings] of runs) {
    if (token !== state.routeToken || state.route !== route) return;
    const latlngs = [];
    for (const ring of rings) {
      const line = new Array(ring.length);
      for (let i = 0; i < ring.length; i++) {
        line[i] = [ring[i][1], ring[i][0]];
        if ((i & 4095) === 4095 && performance.now() > deadline) {
          await nextTask();
          if (token !== state.routeToken || state.route !== route) return;
          deadline = performance.now() + 4;
        }
      }
      latlngs.push(line);
    }
    L.polyline(latlngs, {...style, color, weight: 5.6}).addTo(state.line);
    if (performance.now() > deadline) {
      await nextTask();
      deadline = performance.now() + 4;
    }
  }
  if (token !== state.routeToken || state.route !== route) return;
  const track = new Array(route.track.length);
  for (let i = 0; i < route.track.length; i++) {
    track[i] = [route.track[i][1], route.track[i][0]];
    if ((i & 4095) === 4095 && performance.now() > deadline) {
      await nextTask();
      if (token !== state.routeToken || state.route !== route) return;
      deadline = performance.now() + 4;
    }
  }
  L.polyline(track, {...style, color: "#fff8ea", weight: 2.4}).addTo(state.line);
}

/** Создаёт маркер подписи на маршруте */
function makeLabelMarker(point, text, clock, offset, width, height) {
  const className = clock ? "milestone clock" : "milestone";
  const icon = L.divIcon({
    className,
    html: `<span>${text}</span>`, iconSize: [width, height], iconAnchor: [width / 2, height / 2 - offset]
  });
  const marker = L.marker(point, {icon, keyboard: false, interactive: false, zIndexOffset: -1000}).addTo(state.labels);
  marker._labelText = text;
  marker._labelClass = className;
  marker._labelOffset = offset;
  marker._labelWidth = width;
  marker._labelHeight = height;
  return marker;
}

/** Двигает существующую подпись и при необходимости меняет её текст */
function setLabelMarker(marker, point, text) {
  if (!marker.getLatLng().equals(point)) marker.setLatLng(point);
  if (marker._labelText === text) return;
  marker._labelText = text;
  const span = marker.getElement()?.querySelector("span");
  if (span) {
    span.textContent = text;
    return;
  }
  marker.setIcon(L.divIcon({
    className: marker._labelClass,
    html: `<span>${text}</span>`,
    iconSize: [marker._labelWidth, marker._labelHeight],
    iconAnchor: [marker._labelWidth / 2, marker._labelHeight / 2 - (marker._labelOffset || 0)]
  }));
}

/** Размещает подписи по накопленной длине с учётом масштаба и скорости */
async function drawLabels() {
  const token = ++state.labelToken;
  state.clockToken++;
  state.labelBusy = true;
  state.clockPending = false;
  state.labels.clearLayers();
  state.distanceLabelItems = [];
  state.clockLabelItems = [];
  const route = state.route;
  if (!route) {
    state.labelBusy = false;
    return;
  }
  const zoom = state.map.getZoom();
  const autoStep = zoom >= 16 ? 500 : zoom >= 13 ? 1000 : zoom >= 11 ? 5000 : 10000;
  const step = ui.interval.value === "auto" ? autoStep : Number(ui.interval.value);
  const minutes = Number(ui.minutes.value);
  const times = minutes * state.speed * 1000 / 60;
  const width = 72;
  const height = 26;
  const bounds = state.map.getBounds().pad(0.2);
  const grid = new Map();
  const collides = (x, y) => {
    const cx = Math.floor(x / width);
    const cy = Math.floor(y / height);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = grid.get((cx + dx) + "," + (cy + dy));
        if (!cell) continue;
        for (const other of cell) {
          if (Math.abs(other.x - x) < width && Math.abs(other.y - y) < height) return true;
        }
      }
    }
    return false;
  };
  const occupy = (x, y) => {
    const key = Math.floor(x / width) + "," + Math.floor(y / height);
    const cell = grid.get(key);
    if (cell) cell.push({x, y});
    else grid.set(key, [{x, y}]);
  };
  const {distances, track, meters} = route;
  let deadline = performance.now() + 4;
  for (const [gap, clock] of [[step, false], [times, true]]) {
    if (!gap) continue;
    let index = 1;
    for (let n = 1; n * gap < meters; n++) {
      if ((n & 127) === 0) {
        if (token !== state.labelToken || state.route !== route) return;
        if (performance.now() > deadline) {
          await nextTask();
          if (token !== state.labelToken || state.route !== route) return;
          deadline = performance.now() + 4;
        }
      }
      const target = n * gap / meters * distances.at(-1);
      while (index < track.length - 1 && distances[index] < target) index++;
      const fraction = (target - distances[index - 1]) / (distances[index] - distances[index - 1] || 1);
      const [lon, lat] = track[index - 1];
      const [endLon, endLat] = track[index];
      const point = [lat + (endLat - lat) * fraction, lon + (endLon - lon) * fraction];
      if (!bounds.contains(point)) continue;
      const offset = clock && step ? 32 : 0;
      const pixel = state.map.project(point).add([0, offset]);
      if (collides(pixel.x, pixel.y)) continue;
      occupy(pixel.x, pixel.y);
      const text = clock ? formatTime(n * minutes) : number.format(n * gap / 1000) + " " + t("km");
      const marker = makeLabelMarker(point, text, clock, offset, width, height);
      (clock ? state.clockLabelItems : state.distanceLabelItems).push(marker);
      if (performance.now() > deadline) {
        await nextTask();
        if (token !== state.labelToken || state.route !== route) return;
        deadline = performance.now() + 4;
      }
    }
  }
  if (token === state.labelToken && state.route === route) {
    state.labelBusy = false;
    if (state.clockPending) {
      state.clockPending = false;
      scheduleClockLabels();
    }
    scheduleArrows();
  }
}

/** Асинхронно передвигает временные подписи вдоль маршрута при смене скорости */
async function updateClockLabels() {
  const token = ++state.clockToken;
  if (state.labelBusy) {
    state.clockPending = true;
    return;
  }
  const route = state.route;
  if (!route) return;
  const width = 72;
  const height = 26;
  const bounds = state.map.getBounds().pad(0.2);
  const grid = new Map();
  const collides = (x, y) => {
    const cx = Math.floor(x / width);
    const cy = Math.floor(y / height);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = grid.get((cx + dx) + "," + (cy + dy));
        if (!cell) continue;
        for (const other of cell) {
          if (Math.abs(other.x - x) < width && Math.abs(other.y - y) < height) return true;
        }
      }
    }
    return false;
  };
  const occupy = (x, y) => {
    const key = Math.floor(x / width) + "," + Math.floor(y / height);
    const cell = grid.get(key);
    if (cell) cell.push({x, y});
    else grid.set(key, [{x, y}]);
  };
  for (const marker of state.distanceLabelItems) {
    if (!state.labels.hasLayer(marker)) continue;
    const pixel = state.map.project(marker.getLatLng());
    occupy(pixel.x, pixel.y);
  }
  const zoom = state.map.getZoom();
  const autoStep = zoom >= 16 ? 500 : zoom >= 13 ? 1000 : zoom >= 11 ? 5000 : 10000;
  const step = ui.interval.value === "auto" ? autoStep : Number(ui.interval.value);
  const minutes = Number(ui.minutes.value);
  const times = minutes * state.speed * 1000 / 60;
  const specs = [];
  let deadline = performance.now() + 4;
  if (times) {
    const {distances, track, meters} = route;
    let index = 1;
    for (let n = 1; n * times < meters; n++) {
      if ((n & 127) === 0) {
        if (token !== state.clockToken || state.route !== route) return;
        if (performance.now() > deadline) {
          await nextTask();
          if (token !== state.clockToken || state.route !== route) return;
          deadline = performance.now() + 4;
        }
      }
      const target = n * times / meters * distances.at(-1);
      while (index < track.length - 1 && distances[index] < target) index++;
      const fraction = (target - distances[index - 1]) / (distances[index] - distances[index - 1] || 1);
      const [lon, lat] = track[index - 1];
      const [endLon, endLat] = track[index];
      const point = [lat + (endLat - lat) * fraction, lon + (endLon - lon) * fraction];
      if (!bounds.contains(point)) continue;
      const offset = step ? 32 : 0;
      const pixel = state.map.project(point).add([0, offset]);
      if (collides(pixel.x, pixel.y)) continue;
      occupy(pixel.x, pixel.y);
      specs.push({point, text: formatTime(n * minutes), offset});
      if (performance.now() > deadline) {
        await nextTask();
        if (token !== state.clockToken || state.route !== route) return;
        deadline = performance.now() + 4;
      }
    }
  }
  if (token !== state.clockToken || state.route !== route) return;
  const items = state.clockLabelItems;
  let index = 0;
  while (index < specs.length) {
    if (token !== state.clockToken || state.route !== route) return;
    const spec = specs[index];
    let marker = items[index];
    if (!marker) {
      marker = makeLabelMarker(spec.point, spec.text, true, spec.offset, width, height);
      items[index] = marker;
    } else {
      setLabelMarker(marker, spec.point, spec.text);
    }
    index++;
    if (performance.now() > deadline) {
      await nextTask();
      deadline = performance.now() + 4;
    }
  }
  if (token !== state.clockToken || state.route !== route) return;
  while (items.length > specs.length) {
    const marker = items.pop();
    if (marker) state.labels.removeLayer(marker);
  }
  scheduleArrows();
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
  const bounds = map.getBounds().pad(0.1);
  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const found = [];
  let previous;
  let remaining = 52;
  let index = 0;
  while (index < route.track.length && token === state.arrowToken && state.route === route) {
    const deadline = performance.now() + 4;
    while (index < route.track.length && performance.now() < deadline) {
      const [lon, lat] = route.track[index++];
      if (lon < west || lon > east || lat < south || lat > north) {
        previous = undefined;
        continue;
      }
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
    showStatus(t("noHeight"), true, true);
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
  const missing = [...new Set(refs.map(ref => ref.key))]
    .filter(key => !state.elevations.has(key));
  if (missing.length) {
    const local = new AbortController();
    const stop = () => local.abort();
    const onParentAbort = () => local.abort();
    if (signal.aborted) local.abort();
    else signal.addEventListener("abort", onParentAbort, {once: true});
    let next = 0;
    const worker = async () => {
      try {
        while (next < missing.length && !local.signal.aborted) {
          const key = missing[next++];
          const segment = state.segments.get(key);
          if (!segment) continue;
          const heights = await fetchElevation(segment, local.signal);
          if (local.signal.aborted) return;
          state.elevations.set(key, heights);
          scheduleSave();
        }
      } catch (error) {
        stop();
        throw error;
      }
    };
    try {
      await Promise.all([worker(), worker()]);
    } finally {
      signal.removeEventListener("abort", onParentAbort);
    }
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
  if (values.length < 5) return values;
  const radius = Math.min(3, Math.max(1, Math.floor(100 / step)));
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

/** Обновляет доступность кнопок действий с учётом сохранённых изменений */
function updateActionButtons() {
  const ready = Boolean(state.route) && !state.finishing;
  ui.export.disabled = !state.route || state.downloading || state.finishing;
  ui.save.disabled = !ready || !state.savedDirty;
  ui.finish.disabled = !ready || !state.savedDirty;
}

/** Обновляет показатели и доступность файла */
function showRoute() {
  const route = state.route;
  const profile = route?.profile;
  updateActionButtons();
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
  const pixelWidth = Math.round(width * dpi);
  const pixelHeight = Math.round(height * dpi);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
  ctx.clearRect(0, 0, width, height);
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
  if (!route || state.downloading) return;
  state.downloading = true;
  ui.export.disabled = true;
  try {
    const kml = ui.format.value === "KML";
    const ext = kml ? "kml" : "gpx";
    const profile = route.profile || null;
    const profileRoute = profile ? {...route, profile} : null;
    const name = escapeHtml(t("heading") + " · " + t("brand"));
    const mode = profile ? "absolute" : "clampToGround";
    const parts = [`<?xml version="1.0" encoding="UTF-8"?>\n`, kml
      ? `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>${name}</name><LineString><altitudeMode>${mode}</altitudeMode><coordinates>\n`
      : `<gpx version="1.1" creator="Tropomer" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n`];
    let chunk = [];
    for (let i = 0; i < route.track.length; i++) {
      if (i && i % 1000 === 0) await nextTask();
      if (state.route !== route) return;
      const [lon, lat] = route.track[i];
      const elevation = profileRoute ? trackHeight(profileRoute, i) : null;
      chunk.push(kml
        ? (elevation === null ? `${lon},${lat}` : `${lon},${lat},${elevation}`)
        : `<trkpt lat="${lat}" lon="${lon}">${elevation === null ? "" : `<ele>${elevation}</ele>`}</trkpt>`);
      if (chunk.length >= 500) {
        parts.push(chunk.join("\n") + "\n");
        chunk = [];
      }
    }
    if (chunk.length) parts.push(chunk.join("\n") + "\n");
    parts.push(kml
      ? `</coordinates></LineString></Placemark></kml>`
      : `</trkseg></trk></gpx>`);
    if (state.route !== route) return;
    const file = new Blob(parts, {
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
  } finally {
    state.downloading = false;
    updateActionButtons();
  }
}