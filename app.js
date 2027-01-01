"use strict";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const city = [59.95, 30.27];
const example = [[60.0095, 30.2173], [60.0107, 30.1911], [60.0226, 30.1935]];
const state = {
  points: [], history: [], future: [], route: null, request: null, touchedMap: false,
  speed: 4, revision: 0, saveId: 0
};

if (typeof L === "undefined") showStatus(t("noMap"), true);
else start();

/** Запускает карту и восстанавливает последний маршрут */
async function start() {
  const map = L.map(ui.map, {zoomControl: false, doubleClickZoom: false, worldCopyJump: true}).setView(city, 12);
  state.map = map;
  map.attributionControl.setPrefix(false);
  const credits = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: credits + ' · <a href="https://www.openstreetmap.org/fixthemap">' + t("issue") + '</a>'
  }).addTo(map);
  const topo = L.tileLayer("https://tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 17, maxZoom: 19, zIndex: 2,
    attribution: 'SRTM · © <a href="https://opentopomap.org/about">OpenTopoMap CC BY-SA</a>'
  });
  const trails = L.tileLayer("https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png", {
    maxNativeZoom: 16, maxZoom: 19, opacity: .7, zIndex: 3,
    attribution: '© <a href="https://hiking.waymarkedtrails.org/help/legal">Waymarked Trails CC BY-SA 3.0</a>'
  });
  const hiking = L.layerGroup([topo, trails]).addTo(map);
  ui.layer.onchange = () => {
    if (ui.layer.value === "hike") hiking.addTo(map);
    else hiking.remove();
  };
  L.control.scale({imperial: false}).addTo(map);
  state.markers = L.layerGroup().addTo(map);
  state.line = L.layerGroup().addTo(map);
  state.location = L.layerGroup().addTo(map);
  map.on("click", event => addPoint(event.latlng.wrap()));
  map.on("dragstart zoomstart", () => {
    state.touchedMap = true;
    state.fitPending = false;
  });
  ui["add-center"].onclick = () => addPoint(map.getCenter().wrap());
  ui["zoom-in"].onclick = () => map.zoomIn();
  ui["zoom-out"].onclick = () => map.zoomOut();
  ui.locate.onclick = () => locate(true);
  ui.fit.onclick = fitRoute;
  ui.clear.onclick = () => changePoints([]);
  ui.undo.onclick = () => step(state.history, state.future);
  ui.redo.onclick = () => step(state.future, state.history);
  ui.reverse.onclick = () => changePoints([...state.points].reverse());
  ui.loop.onclick = () => addPoint(state.points[0]);
  ui.example.onclick = () => {
    changePoints(example.map(([lat, lng]) => L.latLng(lat, lng)));
    fitRoute();
    state.fitPending = true;
  };
  ui.export.onclick = download;
  ui.speed.oninput = () => {
    if (!ui.speed.validity.valid) return;
    state.speed = ui.speed.valueAsNumber;
    showRoute();
    save();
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
  ui.profile.open = !matchMedia("(max-width: 700px), (max-height: 550px)").matches;
  new ResizeObserver(drawChart).observe(ui.chart.parentElement);
  new ResizeObserver(() => map.invalidateSize({pan: false})).observe(ui.map);
  showStatus(t("first"));
  try {
    const saved = await openDraft();
    if (state.revision) {
      save();
      return;
    }
    if (saved?.points.length) {
      state.speed = saved.speed;
      ui.speed.value = state.speed;
      const points = saved.points.map(([lat, lng]) => L.latLng(lat, lng));
      changePoints(points, false, saved.route);
      fitRoute();
      state.fitPending = !saved.route?.profile;
      return;
    }
  } catch {
    ui.storage.textContent = t("unsaved");
    ui.storage.className = "error";
  }
  if (!state.touchedMap) locate(false);
}

/** Открывает базу браузера и читает последний трек */
function openDraft() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tropomer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("routes");
    request.onerror = reject;
    request.onsuccess = () => {
      state.db = request.result;
      const read = state.db.transaction("routes").objectStore("routes").get("current");
      read.onsuccess = () => resolve(read.result);
      read.onerror = reject;
    };
  });
}

/** Сохраняет точки и готовую линию в одной транзакции */
function save() {
  state.revision++;
  if (!state.db) return;
  const id = ++state.saveId;
  const points = state.points.map(point => [point.lat, point.lng]);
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
    if (points.length) store.put({points, speed: state.speed, route: state.route}, "current");
    else store.delete("current");
  } catch {
    finish("unsaved");
  }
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
  ui["map-status"].textContent = message;
  ui["map-status"].classList.toggle("error", error);
}

/** Добавляет точку в конец маршрута */
function addPoint(point) {
  if (state.points.at(-1)?.distanceTo(point) < 3) return;
  changePoints([...state.points, point]);
}

/** Перестраивает трек и отбрасывает запоздавшие ответы */
function changePoints(points, remember = true, restored = null) {
  state.touchedMap = true;
  state.fitPending = false;
  if (remember) {
    state.history.push(state.points);
    state.future.length = 0;
  }
  state.points = points;
  state.request?.abort();
  clearTimeout(state.timer);
  state.route = restored;
  state.line.clearLayers();
  showPoints();
  showRoute();
  save();
  if (points.length < 2) {
    showStatus(t(points.length ? "next" : "first"));
    return;
  }
  const controller = new AbortController();
  state.request = controller;
  if (restored) {
    drawLine(restored.track);
    if (!restored.profile) loadHeights(controller.signal);
    else showStatus(t("more"));
    return;
  }
  showStatus(t("routing"));
  state.timer = setTimeout(() => buildRoute(points, controller.signal), 240);
}

/** Показывает одну общую метку для совпадающих старта и финиша */
function showPoints() {
  ui.points.replaceChildren();
  state.markers.clearLayers();
  const count = state.points.length;
  const closed = count > 2 && state.points[0].equals(state.points.at(-1));
  state.points.forEach((point, index) => {
    const label = t(index === 0 ? "start" : index === count - 1 ? "end" : "point");
    const row = document.createElement("li");
    row.innerHTML = `<span class="number">${index + 1}</span><div><strong>${label}</strong><small>${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</small></div><button aria-label="${t("remove")} ${index + 1}">×</button>`;
    row.querySelector("button").onclick = () => changePoints(state.points.filter((_, position) => position !== index));
    ui.points.append(row);
    if (closed && index === count - 1) return;
    const shared = closed && index === 0;
    const icon = L.divIcon({
      className: index > 0 && index === count - 1 ? "marker finish" : "marker",
      html: shared ? "1↻" : String(index + 1), iconSize: [29, 29], iconAnchor: [14, 14]
    });
    const pin = L.marker(point, {icon, draggable: true, title: shared ? t("start") + " / " + t("end") : label}).addTo(state.markers);
    pin.on("dragend", () => {
      const moved = [...state.points];
      moved[index] = pin.getLatLng().wrap();
      if (shared) moved[count - 1] = moved[index];
      changePoints(moved);
    });
  });
  ui["point-count"].textContent = count;
  ui.clear.disabled = ui.fit.disabled = count === 0;
  ui.undo.disabled = !state.history.length;
  ui.redo.disabled = !state.future.length;
  ui.reverse.disabled = count < 2;
  ui.loop.disabled = count < 2 || closed || state.points[0].distanceTo(state.points.at(-1)) < 3;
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
async function getJson(url, signal) {
  const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(18000)])});
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

/** Получает пешеходную геометрию и запрашивает высоты вдоль неё */
async function buildRoute(points, signal) {
  const params = new URLSearchParams({
    lonlats: points.map(({lat, lng}) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join("|"),
    profile: "hiking-beta", alternativeidx: "0", format: "geojson"
  });
  try {
    const result = await getJson(`https://brouter.de/brouter?${params}`, signal);
    if (signal.aborted) return;
    const feature = result.features?.find(item => item.geometry?.type === "LineString");
    const track = feature?.geometry.coordinates.map(([lon, lat]) => [lon, lat]);
    if (!track || track.length < 2 || !track.every(pair => pair.every(Number.isFinite))) throw new Error("empty");
    const distances = [0];
    for (let i = 1; i < track.length; i++) {
      const [lon, lat] = track[i];
      const [beforeLon, beforeLat] = track[i - 1];
      distances.push(distances[i - 1] + L.latLng(lat, lon).distanceTo([beforeLat, beforeLon]));
    }
    if (distances.at(-1) < 1) throw new Error("empty");
    const meters = Number(feature.properties?.["track-length"]) || distances.at(-1);
    state.route = {track, distances, meters, profile: null, loadingProfile: true};
    drawLine(track);
    showRoute();
    save();
  } catch {
    if (!signal.aborted) showStatus(t("noRoute"), true);
    return;
  }
  await loadHeights(signal);
}

/** Рисует трек с контрастной обводкой */
function drawLine(track) {
  const latlngs = track.map(([lon, lat]) => [lat, lon]);
  L.polyline(latlngs, {color: "#fffaf2", weight: 9, interactive: false}).addTo(state.line);
  L.polyline(latlngs, {color: "#cf512f", weight: 5, interactive: false}).addTo(state.line);
}

/** Добавляет высоты к текущему треку */
async function loadHeights(signal) {
  const route = state.route;
  route.loadingProfile = true;
  showRoute();
  showStatus(t("elevation"));
  try {
    const profile = await getProfile(route, signal);
    if (signal.aborted) return;
    route.profile = profile;
    showStatus(t("more"));
  } catch {
    if (signal.aborted) return;
    showStatus(t("noHeight"), true);
  }
  route.loadingProfile = false;
  showRoute();
  if (state.fitPending) fitRoute();
  state.fitPending = false;
  save();
}

/** Берёт высоты через равные интервалы по длине маршрута */
async function getProfile(route, signal) {
  const length = route.distances.at(-1);
  const count = Math.min(100, Math.max(2, Math.ceil(length / 25) + 1));
  const samples = [];
  let index = 1;
  for (let i = 0; i < count; i++) {
    const distance = length * i / (count - 1);
    while (index < route.track.length - 1 && route.distances[index] < distance) index++;
    const start = route.distances[index - 1];
    const fraction = (distance - start) / (route.distances[index] - start || 1);
    const [lon, lat] = route.track[index - 1];
    const [nextLon, nextLat] = route.track[index];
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

/** Обновляет показатели и доступность файла */
function showRoute() {
  const route = state.route;
  const profile = route?.profile;
  ui.export.disabled = !route || route.loadingProfile;
  ui.distance.textContent = route ? formatDistance(route.meters) : "—";
  const minutes = route ? Math.max(1, Math.round(route.meters * 60 / (state.speed * 1000))) : 0;
  const hours = Math.floor(minutes / 60);
  const duration = [];
  if (hours) duration.push(hours + " " + t("h"));
  if (minutes % 60) duration.push(minutes % 60 + " " + t("min"));
  ui.time.textContent = duration.join(" ") || "—";
  let up = 0;
  let down = 0;
  if (profile) {
    let base = profile[0];
    for (const height of profile.slice(1)) {
      if (Math.abs(height - base) < 3) continue;
      up += Math.max(0, height - base);
      down += Math.max(0, base - height);
      base = height;
    }
  }
  ui.ascent.textContent = profile ? `+${Math.round(up)} ${t("m")}` : "—";
  ui.descent.textContent = profile ? `−${Math.round(down)} ${t("m")}` : "—";
  ui.range.textContent = profile ? `${Math.min(...profile)}–${Math.max(...profile)} ${t("m")}` : "";
  ui.chart.hidden = !profile;
  ui.profile.hidden = !profile;
  drawChart();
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
  ctx.beginPath();
  route.profile.forEach((value, index) => {
    const x = left + (right - left) * index / (route.profile.length - 1);
    const y = bottom - (bottom - top) * (value - floor) / (ceiling - floor);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#346548";
  ctx.stroke();
  ctx.lineTo(right, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  ctx.fillStyle = "#487d5028";
  ctx.fill();
}

/** Интерполирует высоту в исходных точках GPS трека */
function trackHeight(route, index) {
  const count = route.profile.length - 1;
  const position = route.distances[index] / route.distances.at(-1) * count;
  const start = Math.floor(position);
  const end = Math.min(count, start + 1);
  return (route.profile[start] + (route.profile[end] - route.profile[start]) * (position - start)).toFixed(1);
}

/** Скачивает GPS трек в выбранном формате */
function download() {
  const route = state.route;
  if (!route) return;
  const kml = ui.format.value === "KML";
  const ext = kml ? "kml" : "gpx";
  const lines = route.track.map(([lon, lat], index) => {
    const elevation = route.profile ? trackHeight(route, index) : null;
    if (kml) return elevation === null ? `${lon},${lat}` : `${lon},${lat},${elevation}`;
    return `<trkpt lat="${lat}" lon="${lon}">${elevation === null ? "" : `<ele>${elevation}</ele>`}</trkpt>`;
  });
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
