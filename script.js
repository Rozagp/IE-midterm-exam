// ---- settings and constants ----

// the two Open-Meteo endpoints
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

// cached data is good for 30 minutes
const CACHE_MAX_AGE = 30 * 60 * 1000;

// localStorage keys
const RECENT_KEY = "weather:recent";
const UNIT_KEY = "weather:unit";

// weather code table
// written once, used by both the main card and the forecast cards
const WEATHER_TABLE = [
  { codes: [0], label: "صاف", icon: "☀️" },
  { codes: [1, 2], label: "کمی ابری", icon: "🌤️" },
  { codes: [3], label: "ابری", icon: "☁️" },
  { codes: [45, 48], label: "مه", icon: "🌫️" },
  { codes: [51, 53, 55, 56, 57], label: "نم‌نم باران", icon: "🌦️" },
  { codes: [61, 63, 65, 66, 67], label: "باران", icon: "🌧️" },
  { codes: [71, 73, 75, 77], label: "برف", icon: "❄️" },
  { codes: [80, 81, 82], label: "رگبار باران", icon: "⛈️" },
  { codes: [85, 86], label: "رگبار برف", icon: "🌨️" },
  { codes: [95, 96, 99], label: "رعد و برق", icon: "🌩️" }
];

// returns the Persian label and icon for a weather code
function describeWeather(code) {
  const row = WEATHER_TABLE.find((r) => r.codes.includes(code));
  return row || { label: "نامشخص", icon: "❔" };
}

// page elements
const form = document.getElementById("search-form");
const input = document.getElementById("city-input");
const searchBtn = document.getElementById("search-btn");
const recentBox = document.getElementById("recent");
const messageBox = document.getElementById("message");
const resultsBox = document.getElementById("results");
const resultsList = document.getElementById("results-list");
const weatherBox = document.getElementById("weather");
const unitBtn = document.getElementById("unit-btn");
const currentCard = document.getElementById("current-card");
const staleBadge = document.getElementById("stale-badge");

// app state: current unit and the last data shown (so the unit toggle needs no new request)
let unit = loadUnit();
let shown = null; // { place, data }

// storage

// reads the saved unit, defaults to Celsius
function loadUnit() {
  try {
    return localStorage.getItem(UNIT_KEY) === "F" ? "F" : "C";
  } catch (e) {
    return "C";
  }
}

// cache key comes from the coordinates, not from what the user typed
function cacheKey(place) {
  return `weather:${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}`;
}

// reads a city's cached data (or null)
function readCache(place) {
  try {
    const raw = localStorage.getItem(cacheKey(place));
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// saves the forecast response with the time it was fetched
function writeCache(place, data) {
  try {
    localStorage.setItem(cacheKey(place), JSON.stringify({ savedAt: Date.now(), data }));
  } catch (e) {
    // storage full, just skip caching
  }
}

// reads the recent cities list
function loadRecent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) || [];
  } catch (e) {
    return [];
  }
}

// moves a city to the front of the recent list, keeps five
function pushRecent(place) {
  const same = (p) => p.latitude === place.latitude && p.longitude === place.longitude;
  const list = [place, ...loadRecent().filter((p) => !same(p))].slice(0, 5);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch (e) {
    // ignore
  }
  renderRecent();
}

// messages and loading state

// shows a message, type is error or info
function showMessage(text, type = "info") {
  messageBox.textContent = text;
  messageBox.className = `message ${type}`;
  messageBox.hidden = false;
}

// hides the message area
function clearMessage() {
  messageBox.hidden = true;
  messageBox.textContent = "";
}

// locks the search and recent buttons while waiting for a response
function setBusy(busy) {
  searchBtn.disabled = busy;
  searchBtn.textContent = busy ? "صبر کنید…" : "جستجو";
  recentBox.querySelectorAll("button").forEach((b) => (b.disabled = busy));
}

// formatting

// formats a number with Persian digits
function faNum(n, digits = 0) {
  return Number(n).toLocaleString("fa-IR", {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0
  });
}

// converts Celsius to the chosen unit and adds the degree sign
function formatTemp(celsius) {
  const value = unit === "F" ? celsius * 9 / 5 + 32 : celsius;
  return `${faNum(Math.round(value))}°`;
}

// turns the API wind unit into Persian
function windUnitFa(u) {
  if (u === "km/h") return "کیلومتر بر ساعت";
  if (u === "m/s") return "متر بر ثانیه";
  if (u === "mph") return "مایل بر ساعت";
  if (u === "kn") return "گره";
  return u || "";
}

// Persian weekday name (UTC so the date doesn't shift)
function weekdayFa(dateStr) {
  return new Date(dateStr).toLocaleDateString("fa-IR", { weekday: "long", timeZone: "UTC" });
}

// requests

// first API: city name in, list of places out
async function searchCities(name) {
  const url = `${GEO_URL}?name=${encodeURIComponent(name)}&count=5&language=fa`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("geocoding failed");
  const json = await res.json();
  // when nothing is found there is no results field at all
  return Array.isArray(json.results) ? json.results : [];
}

// second API: coordinates in, current weather and forecast out
async function fetchForecast(place) {
  const url =
    `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&timezone=auto&forecast_days=7";
  const res = await fetch(url);
  if (!res.ok) throw new Error("forecast failed");
  return res.json();
}

// main flow

// shows weather for a place: cache first, then network, old data if the request fails
async function loadWeather(place) {
  clearMessage();
  resultsBox.hidden = true;
  setBusy(true);

  const cached = readCache(place);
  const age = cached ? Date.now() - cached.savedAt : Infinity;

  // cached data under 30 minutes is shown without a new request
  if (cached && age < CACHE_MAX_AGE) {
    const mins = Math.max(1, Math.round(age / 60000));
    render(place, cached.data, false);
    showMessage(`این داده از حافظه‌ی موقت آمده و ${faNum(mins)} دقیقه پیش گرفته شده است.`, "info");
    pushRecent(place);
    setBusy(false);
    return;
  }

  try {
    const data = await fetchForecast(place);
    writeCache(place, data);
    render(place, data, false);
    pushRecent(place);
  } catch (err) {
    if (cached) {
      // request failed but we have an older copy
      render(place, cached.data, true);
      showMessage("اتصال به سرویس برقرار نشد؛ آخرین داده‌ی ذخیره شده را می‌بینید.", "error");
    } else {
      weatherBox.hidden = true;
      showMessage("گرفتن اطلاعات هوا ممکن نشد. اینترنت را بررسی کنید و دوباره امتحان کنید.", "error");
    }
  } finally {
    setBusy(false);
  }
}

// form submit: validate, search, then pick directly or show the list
async function handleSearch(event) {
  event.preventDefault();
  const name = input.value.trim();

  if (!name) {
    showMessage("لطفاً نام یک شهر را وارد کنید.", "error");
    return;
  }

  clearMessage();
  resultsBox.hidden = true;
  setBusy(true);

  let found;
  try {
    found = await searchCities(name);
  } catch (err) {
    showMessage("جستجوی شهر انجام نشد. اینترنت را بررسی کنید و دوباره امتحان کنید.", "error");
    setBusy(false);
    return;
  }

  if (found.length === 0) {
    weatherBox.hidden = true;
    showMessage("شهری با این نام پیدا نشد.", "error");
    setBusy(false);
  } else if (found.length === 1) {
    setBusy(false);
    await loadWeather(toPlace(found[0]));
  } else {
    setBusy(false);
    renderResults(found);
  }
}

// keeps only the fields we need from a search result
function toPlace(r) {
  return {
    name: r.name,
    admin1: r.admin1 || "",
    country: r.country || "",
    latitude: r.latitude,
    longitude: r.longitude
  };
}

// rendering

// builds the results list so the user can pick one
function renderResults(list) {
  resultsList.innerHTML = "";
  list.forEach((r) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";

    const title = document.createElement("strong");
    title.textContent = r.name;
    const sub = document.createElement("small");
    sub.textContent = [r.admin1, r.country].filter(Boolean).join("، ");

    btn.append(title, sub);
    btn.addEventListener("click", () => loadWeather(toPlace(r)));
    li.appendChild(btn);
    resultsList.appendChild(li);
  });
  resultsBox.hidden = false;
}

// fills the main card and the seven forecast cards
function render(place, data, isStale) {
  shown = { place, data, isStale };
  const cur = data.current;
  const info = describeWeather(cur.weather_code);

  // day/night look is just a class swap
  currentCard.classList.toggle("day", cur.is_day === 1);
  currentCard.classList.toggle("night", cur.is_day !== 1);

  document.getElementById("place-name").textContent = place.name;
  document.getElementById("place-country").textContent =
    [place.admin1, place.country].filter(Boolean).join("، ");
  document.getElementById("current-icon").textContent = info.icon;
  document.getElementById("current-temp").textContent = formatTemp(cur.temperature_2m);
  document.getElementById("current-desc").textContent = info.label;
  document.getElementById("stat-feels").textContent = formatTemp(cur.apparent_temperature);

  // units come from the response itself
  const units = data.current_units || {};
  document.getElementById("stat-humidity").textContent =
    `${faNum(cur.relative_humidity_2m)}${units.relative_humidity_2m === "%" || !units.relative_humidity_2m ? "٪" : " " + units.relative_humidity_2m}`;
  document.getElementById("stat-wind").textContent =
    `${faNum(cur.wind_speed_10m, 1)} ${windUnitFa(units.wind_speed_10m)}`;

  staleBadge.hidden = !isStale;
  renderForecast(data.daily);
  unitBtn.textContent = unit === "F" ? "°F" : "°C";
  weatherBox.hidden = false;
}

// builds the daily cards, item i of every array belongs to day i
function renderForecast(daily) {
  const list = document.getElementById("forecast");
  list.innerHTML = "";

  daily.time.forEach((day, i) => {
    const info = describeWeather(daily.weather_code[i]);
    const li = document.createElement("li");

    li.innerHTML =
      `<div class="day-name"></div>` +
      `<div class="f-icon"></div>` +
      `<div class="f-desc"></div>` +
      `<div class="f-temps"><span class="hi"></span> <span class="lo"></span></div>` +
      `<div class="rain"></div>`;

    li.querySelector(".day-name").textContent = i === 0 ? "امروز" : weekdayFa(day);
    li.querySelector(".f-icon").textContent = info.icon;
    li.querySelector(".f-desc").textContent = info.label;
    li.querySelector(".hi").textContent = formatTemp(daily.temperature_2m_max[i]);
    li.querySelector(".lo").textContent = formatTemp(daily.temperature_2m_min[i]);
    li.querySelector(".rain").textContent =
      `بارش ${faNum(daily.precipitation_probability_max[i] ?? 0)}٪`;

    list.appendChild(li);
  });
}

// puts the last five cities under the form
function renderRecent() {
  const list = loadRecent();
  recentBox.innerHTML = "";
  if (list.length === 0) {
    recentBox.hidden = true;
    return;
  }

  const label = document.createElement("span");
  label.textContent = "اخیراً:";
  recentBox.appendChild(label);

  list.forEach((place) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = place.name;
    // goes straight to the forecast API, no geocoding
    btn.addEventListener("click", () => loadWeather(place));
    recentBox.appendChild(btn);
  });
  recentBox.hidden = false;
}

// events and startup

// unit toggle: only redraws the temperatures and saves the choice
unitBtn.addEventListener("click", () => {
  unit = unit === "C" ? "F" : "C";
  try {
    localStorage.setItem(UNIT_KEY, unit);
  } catch (e) {
    // couldn't save, page still works
  }
  if (shown) render(shown.place, shown.data, shown.isStale);
  unitBtn.textContent = unit === "F" ? "°F" : "°C";
});

form.addEventListener("submit", handleSearch);

// on load, show recent cities and the saved unit
unitBtn.textContent = unit === "F" ? "°F" : "°C";
renderRecent();
