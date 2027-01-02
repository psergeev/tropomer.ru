"use strict";

const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
const language = languages.map(code => code.split("-")[0]).find(code => ["ru", "en"].includes(code)) || "en";
const locale = language === "ru" ? "ru-RU" : "en-GB";
const number = new Intl.NumberFormat(locale, {maximumFractionDigits: 2});
const strings = {
  brand: ["Тропомер", "Tropomer"],
  title: ["Тропомер — построить пеший маршрут по тропам и скачать GPX", "Tropomer — Hiking route planner and free GPX downloads"],
  free: ["Скачивание GPS-треков всегда бесплатно и без подписки", "GPS track downloads are always free. No subscription required."],
  ai: ["Сайт создан с помощью ИИ", "Built with AI"],
  seoAbout: ["Тропомер — бесплатный онлайн-планировщик пеших маршрутов по тропам и дорогам OpenStreetMap. Постройте маршрут по точкам на карте, оцените длину, время в пути, набор и сброс высоты, посмотрите профиль высот и скачайте GPS-трек в GPX или KML — без регистрации и подписки. Официальные пешие и велосипедные маршруты Ленинградской области показаны на карте.", "Tropomer is a free online hiking route planner built on OpenStreetMap trails and roads. Plan a route point by point, check distance, moving time, ascent and descent, view the elevation profile and download the GPS track as GPX or KML — no sign-up or subscription. Official hiking and cycling routes of Leningrad Oblast are shown on the map."],
  heading: ["Пеший маршрут", "Hiking route"],
  undo: ["Отменить", "Undo"],
  redo: ["Повторить", "Redo"],
  retry: ["Повторить расчёт", "Retry calculation"],
  download: ["Скачать", "Download"],
  format: ["Формат трека", "Track format"],
  map: ["Карта маршрута", "Route map"],
  collapse: ["Свернуть или раскрыть панель", "Toggle route details"],
  distance: ["Дистанция", "Distance"],
  time: ["В пути", "Moving time"],
  up: ["Набор", "Ascent"],
  down: ["Сброс", "Descent"],
  speed: ["Скорость ходьбы", "Walking speed"],
  kmh: ["км/ч", "km/h"],
  km: ["км", "km"],
  m: ["м", "m"],
  h: ["ч", "h"],
  min: ["мин", "min"],
  reverse: ["Развернуть", "Reverse"],
  loop: ["Замкнуть", "Close loop"],
  points: ["Точки", "Waypoints"],
  labels: ["Метки на маршруте", "Route labels"],
  labelTime: ["Время", "Time"],
  auto: ["По масштабу", "Auto"],
  off: ["Выкл.", "Off"],
  half: ["0,5 км", "0.5 km"],
  one: ["1 км", "1 km"],
  five: ["5 км", "5 km"],
  quarter: ["15 мин", "15 min"],
  thirty: ["30 мин", "30 min"],
  hour: ["1 ч", "1 h"],
  center: ["В центре карты", "At map centre"],
  clear: ["Очистить", "Clear"],
  save: ["Сохранить", "Save"],
  finishRoute: ["Завершить маршрут", "Finish route"],
  routeFinished: ["Маршрут сохранён · можно строить новый", "Route saved · start a new one"],
  currentRoute: ["Текущий", "Current"],
  savedRoutes: ["Мои маршруты", "My routes"],
  noSaved: ["Пока нет сохранённых маршрутов", "No saved routes yet"],
  routeName: ["Маршрут", "Route"],
  removeRoute: ["Удалить маршрут", "Delete route"],
  confirmDeleteTitle: ["Удалить маршрут?", "Delete route?"],
  confirmDeleteNote: ["Маршрут исчезнет из сохранённых и с карты. Это действие нельзя отменить.", "The route will be removed from saved routes and from the map. This cannot be undone."],
  cancel: ["Отмена", "Cancel"],
  delete: ["Удалить", "Delete"],
  lastPoint: ["Последняя точка", "Last point"],
  slopeHint: ["Цвет линии: синий — спуск, жёлтый и красный — подъём", "Line colour: blue is descent, yellow and red are ascent"],
  layer: ["Вид карты", "Map style"],
  paths: ["Тропы", "Trails"],
  hike: ["Рельеф", "Terrain"],
  noPaths: ["Подсветка троп недоступна", "Trail highlights unavailable"],
  osm: ["Обычная", "Standard"],
  zoomIn: ["Приблизить", "Zoom in"],
  zoomOut: ["Отдалить", "Zoom out"],
  locate: ["Моё местоположение", "My location"],
  fit: ["Весь маршрут", "Fit route"],
  profile: ["Профиль высот", "Elevation profile"],
  start: ["Старт", "Start"],
  end: ["Финиш", "Finish"],
  point: ["Точка", "Waypoint"],
  remove: ["Удалить точку", "Remove waypoint"],
  first: ["Нажмите на карту, чтобы поставить старт", "Click the map to set your start"],
  next: ["Нажмите на карту, чтобы проложить путь", "Click the map to build your route"],
  more: ["Добавляйте точки или перетаскивайте их", "Add points or drag them to adjust"],
  routing: ["Прокладываем маршрут…", "Finding a trail…"],
  snapping: ["Притягиваем к тропе…", "Snapping to a trail…"],
  elevation: ["Уточняем высоты…", "Loading elevations…"],
  noRoute: ["Путь не найден. Проверьте сеть или сдвиньте точки ближе к тропе", "No route. Check your connection or move points closer to a trail"],
  noHeight: ["Высоты недоступны. Можно скачать трек без высот", "Elevation unavailable. You can download the track without heights"],
  noMap: ["Карта недоступна. Проверьте подключение", "Map unavailable. Check your connection"],
  noLocation: ["Геолокация недоступна. Нужны HTTPS и разрешение браузера", "Location requires HTTPS and browser permission"],
  saved: ["Сохранено в этом браузере", "Saved in this browser"],
  savedMemory: ["Сохранено до закрытия вкладки", "Saved until the tab is closed"],
  saveFailed: ["Не удалось сохранить маршрут", "Could not save route"],
  deleteFailed: ["Не удалось удалить маршрут", "Could not delete route"],
  openFailed: ["Не удалось открыть маршрут", "Could not open route"],
  saving: ["Сохраняем…", "Saving…"],
  unsaved: ["Автосохранение недоступно", "Autosave unavailable"],
  cleared: ["Маршрут очищен", "Route cleared"],
  clearedUndo: ["Маршрут очищен · можно отменить", "Route cleared · undo available"],
  failedPart: ["Участок", "Section"],
  issue: ["Ошибка на карте", "Report map issue"]
};

/** Берёт строку активного языка */
function t(key) {
  return strings[key][language === "ru" ? 0 : 1];
}

document.documentElement.lang = language;
document.title = t("title");
const meta = {
  ru: {
    description: "Постройте пеший маршрут по точкам на карте, узнайте длину, время в пути и набор высоты. Скачивайте GPS-треки в GPX и KML бесплатно и без подписки.",
    ogTitle: "Тропомер — планировщик пеших маршрутов",
    ogDescription: "Походная карта, расчёт времени и профиль высот. Скачать GPX и KML всегда можно бесплатно.",
    ogLocale: "ru_RU",
    name: "Тропомер",
    ldDescription: "Планировщик пеших маршрутов по тропам с профилем высот и экспортом GPS-треков в GPX и KML.",
    ldFeatures: [
      "Планирование пеших маршрутов по тропам OpenStreetMap",
      "Профиль высот и расчёт набора высоты",
      "Экспорт GPS-треков в GPX и KML",
      "Сохранение маршрутов в браузере"
    ]
  },
  en: {
    description: "Build a hiking route point by point on the map, check distance, moving time and elevation gain. Download GPS tracks as GPX and KML for free, with no subscription.",
    ogTitle: "Tropomer — hiking route planner",
    ogDescription: "Hiking map, time estimates and elevation profile. Download GPX and KML for free.",
    ogLocale: "en_US",
    name: "Tropomer",
    ldDescription: "Hiking route planner with elevation profile and GPX/KML export.",
    ldFeatures: [
      "Hiking route planning on OpenStreetMap trails",
      "Elevation profile and ascent calculation",
      "GPX and KML track export",
      "Saved routes in the browser"
    ]
  }
}[language === "ru" ? "ru" : "en"];
const setMeta = (selector, value) => {
  const node = document.querySelector(selector);
  if (node) node.setAttribute("content", value);
};
setMeta('meta[name="description"]', meta.description);
setMeta('meta[property="og:title"]', meta.ogTitle);
setMeta('meta[property="og:description"]', meta.ogDescription);
setMeta('meta[property="og:locale"]', meta.ogLocale);
setMeta('meta[name="twitter:title"]', meta.ogTitle);
setMeta('meta[name="twitter:description"]', meta.ogDescription);
const ld = document.querySelector('script[type="application/ld+json"]');
if (ld) {
  try {
    const data = JSON.parse(ld.textContent);
    data.name = meta.name;
    data.description = meta.ldDescription;
    data.featureList = meta.ldFeatures;
    ld.textContent = JSON.stringify(data);
  } catch {}
}
for (const node of document.querySelectorAll("[data-text]")) node.textContent = t(node.dataset.text);
for (const node of document.querySelectorAll("[data-label]")) {
  const label = t(node.dataset.label);
  if (!node.hasAttribute("data-no-title")) node.title = label;
  node.setAttribute("aria-label", label);
}
