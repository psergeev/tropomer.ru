"use strict";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const city = [59.95, 30.27];
const limit = 20;
const number = new Intl.NumberFormat("ru-RU", {maximumFractionDigits: 2});
const example = [[60.0095, 30.2173], [60.0107, 30.1911], [60.0226, 30.1935]];
const state = {points: [], history: [], route: null, request: null, touchedMap: false};

if (typeof L === "undefined") {
  showStatus("Карта не загрузилась. Проверьте подключение и обновите страницу", true);
} else {
  start();
}

/** Запускает карту и привязывает кнопки */
function start() {
  const map = L.map(ui.map, {zoomControl: false, doubleClickZoom: false, worldCopyJump: true}).setView(city, 12);
  state.map = map;
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://www.openstreetmap.org/fixthemap">Сообщить об ошибке</a>'
  }).addTo(map);
  let hasTile = false;
  tiles.on("tileload", () => {
    if (!hasTile && ui["map-status"].textContent === "Не удалось загрузить карту") showStatus("Нажмите на карту, чтобы поставить точку");
    hasTile = true;
  });
  tiles.on("load", () => {
    if (!hasTile && !state.points.length) showStatus("Не удалось загрузить карту", true);
  });
  L.control.scale({imperial: false}).addTo(map);
  state.markers = L.layerGroup().addTo(map);
  state.line = L.layerGroup().addTo(map);
  state.location = L.layerGroup().addTo(map);
  map.on("click", event => addPoint(event.latlng.wrap()));
  map.on("dragstart zoomstart", () => { state.touchedMap = true; });
  ui["add-center"].onclick = () => addPoint(map.getCenter().wrap());
  ui["zoom-in"].onclick = () => map.zoomIn();
  ui["zoom-out"].onclick = () => map.zoomOut();
  ui.locate.onclick = () => locate(true);
  ui.fit.onclick = fitRoute;
  ui.clear.onclick = () => changePoints([]);
  ui.undo.onclick = () => changePoints(state.history.pop(), false);
  ui.example.onclick = () => {
    changePoints(example.map(([lat, lng]) => L.latLng(lat, lng)));
    fitRoute();
  };
  ui.export.onclick = download;
  new ResizeObserver(drawChart).observe(ui.chart.parentElement);
  locate(false);
}

/** Показывает геопозицию если браузер её предоставил */
function locate(manual) {
  const fail = () => {
    if (manual) {
      showStatus("Геолокация недоступна. Проверьте разрешение в браузере", true);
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
  if (state.points.length >= limit) {
    showStatus("В маршруте может быть до 20 точек", true);
    return;
  }
  if (state.points.at(-1)?.distanceTo(point) < 3) return;
  changePoints([...state.points, point]);
}

/** Пересчитывает маршрут при любом изменении точек */
function changePoints(points, remember = true) {
  state.touchedMap = true;
  if (remember) state.history.push(state.points);
  state.points = points;
  state.request?.abort();
  state.route = null;
  state.line.clearLayers();
  showPoints();
  showRoute();
  if (points.length < 2) {
    showStatus(points.length ? "Поставьте следующую точку" : "Нажмите на карту, чтобы поставить точку");
    return;
  }
  const controller = new AbortController();
  state.request = controller;
  showStatus("Ищем маршрут по тропам…");
  buildRoute(points, controller.signal);
}

/** Показывает список и редактируемые маркеры */
function showPoints() {
  ui.points.replaceChildren();
  state.markers.clearLayers();
  const count = state.points.length;
  state.points.forEach((point, index) => {
    const label = index === 0 ? "Старт" : index === count - 1 ? "Финиш" : "Промежуточная точка";
    const row = document.createElement("li");
    row.className = "point";
    row.innerHTML = `<span class="number">${index + 1}</span><div><strong>${label}</strong><small>${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</small></div><button class="remove" aria-label="Удалить точку ${index + 1}">×</button>`;
    row.querySelector("button").onclick = () => changePoints(state.points.filter((_, position) => position !== index));
    ui.points.append(row);
    const icon = L.divIcon({
      className: index > 0 && index === count - 1 ? "marker finish" : "marker",
      html: String(index + 1), iconSize: [27, 27], iconAnchor: [13, 13]
    });
    const pin = L.marker(point, {icon, draggable: true, title: `Точка ${index + 1} · ${label}`}).addTo(state.markers);
    pin.on("dragend", () => changePoints(state.points.map((current, position) => position === index ? pin.getLatLng().wrap() : current)));
  });
  ui["point-count"].textContent = count;
  ui.clear.disabled = ui.fit.disabled = count === 0;
  ui.undo.disabled = !state.history.length;
  ui["add-center"].disabled = count >= limit;
}

/** Помещает маршрут или его опорные точки в границы карты */
function fitRoute() {
  if (!state.points.length) return;
  const track = state.route?.track ?? [];
  const bounds = L.latLngBounds([...state.points, ...track.map(([lon, lat]) => [lat, lon])]);
  state.map.fitBounds(bounds, {padding: [52, 52], maxZoom: 16});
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
    const seconds = Number(feature.properties?.["total-time"]) || meters / (4000 / 3600);
    state.route = {track, distances, meters, seconds, profile: null, loadingProfile: true};
    const latlngs = track.map(([lon, lat]) => [lat, lon]);
    L.polyline(latlngs, {color: "#fffaf2", weight: 9, opacity: .94, interactive: false}).addTo(state.line);
    L.polyline(latlngs, {color: "#cf512f", weight: 5, opacity: 1, interactive: false}).addTo(state.line);
    showRoute();
  } catch {
    if (!signal.aborted) showStatus("Не удалось построить маршрут. Проверьте сеть и точки на тропах", true);
    return;
  }
  showStatus("Маршрут построен · получаем высоты…");
  try {
    const profile = await getProfile(state.route, signal);
    if (signal.aborted) return;
    state.route.profile = profile;
    state.route.loadingProfile = false;
    showRoute();
    showStatus("Нажмите на карту, чтобы продолжить маршрут");
  } catch {
    if (signal.aborted) return;
    state.route.loadingProfile = false;
    showRoute();
    ui["chart-empty"].textContent = "Сервис высот не вернул данные";
    showStatus("Маршрут построен · высоты недоступны", true);
  }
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
  ui.distance.textContent = route ? `${number.format(route.meters / 1000)} км` : "—";
  const minutes = route ? Math.max(1, Math.round(route.seconds / 60)) : 0;
  ui.time.textContent = minutes ? (minutes < 60 ? `≈ ${minutes} мин` : `≈ ${Math.floor(minutes / 60)} ч ${minutes % 60} мин`) : "—";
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
  ui.ascent.textContent = profile ? `+${Math.round(up)} м` : "—";
  ui.descent.textContent = profile ? `−${Math.round(down)} м` : "—";
  ui.range.textContent = profile ? `${Math.min(...profile)}–${Math.max(...profile)} м` : "";
  ui.chart.hidden = !profile;
  ui["chart-empty"].hidden = Boolean(profile);
  ui["chart-empty"].textContent = route ? "Загружаем высоты…" : "Появится после построения маршрута";
  drawChart();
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
    ctx.fillText(`${Math.round(ceiling - (ceiling - floor) * step / 2)} м`, 0, y + 3);
  }
  ctx.textAlign = "left";
  ctx.fillText("0", left, height - 3);
  ctx.textAlign = "right";
  ctx.fillText(`${number.format(route.meters / 1000)} км`, right, height - 3);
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
  const name = "Пеший маршрут · Тропомер";
  const mode = route.profile ? "absolute" : "clampToGround";
  const xml = kml
    ? `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>${name}</name><LineString><altitudeMode>${mode}</altitudeMode><coordinates>\n${lines.join("\n")}\n</coordinates></LineString></Placemark></kml>`
    : `<gpx version="1.1" creator="Тропомер" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n${lines.join("\n")}\n</trkseg></trk></gpx>`;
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
