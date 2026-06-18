#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { chromium, Browser, BrowserContext, Page } from "playwright";

// ─── Config ───────────────────────────────────────────────────────────────────

const EMAIL = process.env.AVIS_EMAIL ?? "";
const PASSWORD = process.env.AVIS_PASSWORD ?? "";
const AWD = process.env.AVIS_AWD ?? "";
const HEADLESS = process.env.AVIS_HEADLESS !== "false";
const BASE_URL = "https://www.avis.com";

// ─── Browser session ──────────────────────────────────────────────────────────

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;
let loggedIn = false;

async function getPage(): Promise<Page> {
  if (!browser) {
    browser = await chromium.launch({ headless: HEADLESS });
    context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 900 },
    });
    page = await context.newPage();
  }
  if (!page) {
    page = await context!.newPage();
  }
  return page;
}

async function ensureLoggedIn(p: Page): Promise<void> {
  if (loggedIn) return;
  if (!EMAIL || !PASSWORD) {
    throw new Error("AVIS_EMAIL and AVIS_PASSWORD environment variables required for this action");
  }
  await login(p);
}

async function login(p: Page): Promise<void> {
  await p.goto(`${BASE_URL}/en/home`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);

  // Look for sign-in link
  const signInSelectors = [
    'a[href*="signin"]',
    'a[href*="login"]',
    '[data-id="sign-in"]',
    'button:has-text("Sign In")',
    'a:has-text("Sign In")',
  ];

  for (const sel of signInSelectors) {
    try {
      await p.click(sel, { timeout: 3000 });
      break;
    } catch {
      // try next
    }
  }

  await p.waitForTimeout(2000);

  // Fill email
  await p.fill('input[type="email"], input[name="username"], input[id*="email"]', EMAIL);
  await p.fill('input[type="password"], input[name="password"], input[id*="password"]', PASSWORD);

  // Submit
  await p.click('button[type="submit"], button:has-text("Sign In"), button:has-text("Log In")');

  try {
    await p.waitForNavigation({ timeout: 15000 });
  } catch {
    // may already be navigated
  }

  await p.waitForTimeout(2000);
  loggedIn = true;
}

function formatDate(d: string): string {
  // Accepts YYYY-MM-DD, returns MM/DD/YYYY
  const parts = d.split("-");
  if (parts.length === 3) return `${parts[1]}/${parts[2]}/${parts[0]}`;
  return d;
}

// ─── Tool handlers ────────────────────────────────────────────────────────────

async function searchCars(args: {
  pickup_location: string;
  return_location?: string;
  pickup_date: string;
  return_date: string;
  pickup_time?: string;
  return_time?: string;
  car_class?: string;
  driver_age?: number;
}): Promise<object> {
  const p = await getPage();

  const pickupDate = formatDate(args.pickup_date);
  const returnDate = formatDate(args.return_date);
  const pickupTime = args.pickup_time ?? "12:00 PM";
  const returnTime = args.return_time ?? "12:00 PM";
  const returnLoc = args.return_location ?? args.pickup_location;

  // Navigate to Avis search page
  await p.goto(`${BASE_URL}/en/home`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);

  // Try to fill search form
  try {
    // Pickup location
    const pickupSelectors = [
      '#pickupLocation',
      'input[name*="pickup"]',
      'input[placeholder*="Pick-up"]',
      'input[placeholder*="Pickup"]',
      'input[id*="pickup"]',
    ];
    for (const sel of pickupSelectors) {
      try {
        await p.fill(sel, args.pickup_location, { timeout: 3000 });
        await p.waitForTimeout(1000);
        // Select first autocomplete suggestion
        try {
          await p.click('.autocomplete-suggestion:first-child, [class*="suggestion"]:first-child, li[role="option"]:first-child', { timeout: 2000 });
        } catch { /* no autocomplete */ }
        break;
      } catch { /* try next */ }
    }

    // Return location if different
    if (returnLoc !== args.pickup_location) {
      const returnSelectors = [
        '#returnLocation',
        'input[name*="return"]',
        'input[placeholder*="Return"]',
        'input[id*="return"]',
      ];
      for (const sel of returnSelectors) {
        try {
          await p.fill(sel, returnLoc, { timeout: 3000 });
          await p.waitForTimeout(1000);
          try {
            await p.click('.autocomplete-suggestion:first-child, [class*="suggestion"]:first-child, li[role="option"]:first-child', { timeout: 2000 });
          } catch { /* no autocomplete */ }
          break;
        } catch { /* try next */ }
      }
    }

    // Dates
    const dateFields = await p.$$('input[type="text"][class*="date"], input[placeholder*="date"], input[id*="date"]');
    if (dateFields.length >= 2) {
      await dateFields[0].fill(pickupDate);
      await dateFields[1].fill(returnDate);
    }

    // Times
    const timeFields = await p.$$('select[id*="time"], select[name*="time"]');
    if (timeFields.length >= 2) {
      await timeFields[0].selectOption({ label: pickupTime }).catch(() => {});
      await timeFields[1].selectOption({ label: returnTime }).catch(() => {});
    }

    // AWD discount
    if (AWD) {
      const awdSel = 'input[id*="awd"], input[name*="awd"], input[placeholder*="AWD"]';
      try {
        await p.fill(awdSel, AWD, { timeout: 2000 });
      } catch { /* not visible */ }
    }

    // Submit
    const submitSel = 'button[type="submit"], button:has-text("Select My Car"), button:has-text("Search")';
    await p.click(submitSel);
    await p.waitForTimeout(5000);
  } catch (e) {
    // Fall back to URL-based search
    const params = new URLSearchParams({
      'action': 'googleplex-search',
      'type': '2',
      'roundtrip': 'true',
      'from.city': args.pickup_location,
      'from.date': pickupDate,
      'from.time': pickupTime,
      'to.city': returnLoc,
      'to.date': returnDate,
      'to.time': returnTime,
    });
    await p.goto(`${BASE_URL}/en/cars?${params}`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await p.waitForTimeout(5000);
  }

  // Extract car results
  const cars = await p.evaluate((carClass) => {
    const results: Array<{
      id: string;
      name: string;
      category: string;
      price_per_day: string;
      total_price: string;
      features: string[];
      image: string;
      car_class: string;
    }> = [];

    // Try multiple selectors for car cards
    const cardSelectors = [
      '[class*="car-card"]',
      '[class*="vehicle-card"]',
      '[class*="CarCard"]',
      '[data-vehicle]',
      '.carRow',
      '.vehicle-row',
    ];

    let cards: NodeListOf<Element> | null = null;
    for (const sel of cardSelectors) {
      const found = document.querySelectorAll(sel);
      if (found.length > 0) { cards = found; break; }
    }

    if (!cards) {
      // Generic fallback: find sections with price info
      const priceEls = document.querySelectorAll('[class*="price"], [class*="rate"]');
      priceEls.forEach((el, i) => {
        const section = el.closest('li, article, div[class*="card"], div[class*="row"]');
        if (section && !results.find(r => r.id === `car-${i}`)) {
          const name = section.querySelector('h2, h3, h4, [class*="name"], [class*="title"]');
          const price = section.querySelector('[class*="price"], [class*="rate"], [class*="cost"]');
          const img = section.querySelector('img');
          results.push({
            id: `car-${i}`,
            name: name?.textContent?.trim() ?? `Vehicle ${i + 1}`,
            category: '',
            price_per_day: price?.textContent?.trim() ?? 'See site',
            total_price: '',
            features: [],
            image: img?.src ?? '',
            car_class: '',
          });
        }
      });
      return results.slice(0, 10);
    }

    cards.forEach((card, i) => {
      const name = card.querySelector('[class*="name"], [class*="title"], h2, h3, h4');
      const category = card.querySelector('[class*="category"], [class*="class"], [class*="type"]');
      const priceDay = card.querySelector('[class*="price-per-day"], [class*="day-rate"], [class*="perDay"]');
      const totalPrice = card.querySelector('[class*="total"], [class*="estimated"]');
      const img = card.querySelector('img');
      const featureEls = card.querySelectorAll('[class*="feature"], [class*="spec"], li');

      const features: string[] = [];
      featureEls.forEach(f => {
        const text = f.textContent?.trim();
        if (text && text.length < 60) features.push(text);
      });

      const carClassText = category?.textContent?.trim() ?? '';
      if (carClass && carClassText && !carClassText.toLowerCase().includes(carClass.toLowerCase())) {
        return; // filter by car class
      }

      results.push({
        id: card.getAttribute('data-vehicle') ?? card.getAttribute('data-id') ?? `car-${i}`,
        name: name?.textContent?.trim() ?? `Vehicle ${i + 1}`,
        category: carClassText,
        price_per_day: priceDay?.textContent?.trim() ?? '',
        total_price: totalPrice?.textContent?.trim() ?? '',
        features: features.slice(0, 8),
        image: img?.src ?? '',
        car_class: carClassText,
      });
    });

    return results.slice(0, 20);
  }, args.car_class ?? null);

  return {
    pickup_location: args.pickup_location,
    return_location: returnLoc,
    pickup_date: args.pickup_date,
    return_date: args.return_date,
    cars,
    count: cars.length,
    url: p.url(),
  };
}

async function getCarDetails(args: { car_id?: string; car_name?: string; url?: string }): Promise<object> {
  const p = await getPage();

  if (args.url) {
    await p.goto(args.url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await p.waitForTimeout(2000);
  } else if (args.car_name) {
    // Look for the car on the current results page or navigate to search
    const currentUrl = p.url();
    if (!currentUrl.includes("avis.com/en/cars")) {
      return { error: "Please run search_cars first to get a results page, then use car_name or url to get details." };
    }

    // Click on the matching car
    const clicked = await p.evaluate((name) => {
      const cards = document.querySelectorAll('[class*="car-card"], [class*="vehicle"], .carRow');
      for (const card of cards) {
        const titleEl = card.querySelector('h2, h3, h4, [class*="name"]');
        if (titleEl?.textContent?.toLowerCase().includes(name.toLowerCase())) {
          const link = card.querySelector('a') ?? (card as HTMLElement);
          (link as HTMLElement).click();
          return true;
        }
      }
      return false;
    }, args.car_name);

    if (!clicked) return { error: `Car "${args.car_name}" not found on current page` };
    await p.waitForTimeout(3000);
  }

  const details = await p.evaluate(() => {
    const name = document.querySelector('h1, h2, [class*="vehicle-name"], [class*="car-name"]')?.textContent?.trim();
    const category = document.querySelector('[class*="category"], [class*="class"]')?.textContent?.trim();
    const img = (document.querySelector('[class*="vehicle-image"] img, [class*="car-image"] img') as HTMLImageElement)?.src;

    const rates: Array<{ label: string; price: string }> = [];
    const rateEls = document.querySelectorAll('[class*="rate"], [class*="price"]');
    rateEls.forEach(el => {
      const label = el.querySelector('[class*="label"], [class*="name"]')?.textContent?.trim();
      const price = el.querySelector('[class*="amount"], [class*="value"]')?.textContent?.trim() ?? el.textContent?.trim();
      if (price) rates.push({ label: label ?? 'Rate', price });
    });

    const features: string[] = [];
    const featureEls = document.querySelectorAll('[class*="feature"] li, [class*="spec"] li, [class*="include"] li');
    featureEls.forEach(f => {
      const t = f.textContent?.trim();
      if (t) features.push(t);
    });

    const policies: string[] = [];
    const policyEls = document.querySelectorAll('[class*="policy"] p, [class*="terms"] p');
    policyEls.forEach(p2 => {
      const t = p2.textContent?.trim();
      if (t) policies.push(t);
    });

    return { name, category, image: img, rates: rates.slice(0, 10), features: features.slice(0, 15), policies: policies.slice(0, 5) };
  });

  return { ...details, url: p.url() };
}

async function getReservations(): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);

  // Navigate to reservations
  const reservationUrls = [
    `${BASE_URL}/en/reservation/search`,
    `${BASE_URL}/en/profile/reservations`,
    `${BASE_URL}/en/reservation/my-reservations`,
  ];

  let navigated = false;
  for (const url of reservationUrls) {
    try {
      await p.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await p.waitForTimeout(3000);
      navigated = true;
      break;
    } catch { /* try next */ }
  }

  if (!navigated) {
    return { error: "Could not navigate to reservations page" };
  }

  const reservations = await p.evaluate(() => {
    const results: Array<{
      confirmation_number: string;
      pickup_location: string;
      return_location: string;
      pickup_date: string;
      return_date: string;
      vehicle: string;
      status: string;
      total: string;
    }> = [];

    const cardSels = [
      '[class*="reservation-card"]',
      '[class*="booking-card"]',
      '[class*="reservation-item"]',
      'tr[class*="reservation"]',
    ];

    let cards: NodeListOf<Element> | null = null;
    for (const sel of cardSels) {
      const found = document.querySelectorAll(sel);
      if (found.length > 0) { cards = found; break; }
    }

    if (!cards) {
      // Try table rows
      const rows = document.querySelectorAll('table tbody tr');
      rows.forEach((row, i) => {
        const cells = row.querySelectorAll('td');
        if (cells.length >= 3) {
          results.push({
            confirmation_number: cells[0]?.textContent?.trim() ?? `res-${i}`,
            pickup_location: cells[1]?.textContent?.trim() ?? '',
            return_location: cells[2]?.textContent?.trim() ?? '',
            pickup_date: cells[3]?.textContent?.trim() ?? '',
            return_date: cells[4]?.textContent?.trim() ?? '',
            vehicle: cells[5]?.textContent?.trim() ?? '',
            status: cells[6]?.textContent?.trim() ?? 'Unknown',
            total: cells[7]?.textContent?.trim() ?? '',
          });
        }
      });
      return results;
    }

    cards.forEach((card, i) => {
      const conf = card.querySelector('[class*="confirm"], [class*="number"]')?.textContent?.trim() ?? `RES-${i}`;
      const pickup = card.querySelector('[class*="pickup-loc"], [class*="from"]')?.textContent?.trim() ?? '';
      const ret = card.querySelector('[class*="return-loc"], [class*="to"]')?.textContent?.trim() ?? '';
      const pickupDate = card.querySelector('[class*="pickup-date"]')?.textContent?.trim() ?? '';
      const returnDate = card.querySelector('[class*="return-date"]')?.textContent?.trim() ?? '';
      const vehicle = card.querySelector('[class*="vehicle"], [class*="car"]')?.textContent?.trim() ?? '';
      const status = card.querySelector('[class*="status"]')?.textContent?.trim() ?? 'Unknown';
      const total = card.querySelector('[class*="total"], [class*="price"]')?.textContent?.trim() ?? '';

      results.push({ confirmation_number: conf, pickup_location: pickup, return_location: ret, pickup_date: pickupDate, return_date: returnDate, vehicle, status, total });
    });

    return results;
  });

  return { reservations, count: reservations.length, url: p.url() };
}

async function createReservation(args: {
  pickup_location: string;
  return_location?: string;
  pickup_date: string;
  return_date: string;
  pickup_time?: string;
  return_time?: string;
  car_class?: string;
  first_name: string;
  last_name: string;
  email?: string;
  phone?: string;
  flight_number?: string;
  extras?: string[];
}): Promise<object> {
  const p = await getPage();

  // Search for cars first
  const searchResult = await searchCars({
    pickup_location: args.pickup_location,
    return_location: args.return_location,
    pickup_date: args.pickup_date,
    return_date: args.return_date,
    pickup_time: args.pickup_time,
    return_time: args.return_time,
    car_class: args.car_class,
  }) as { url: string; cars: Array<{ name: string }> };

  if (!searchResult.cars || searchResult.cars.length === 0) {
    return { error: "No cars available for the selected dates and location" };
  }

  // Select first available car (or matching class)
  await p.waitForTimeout(1000);

  let selected = false;
  const selectSelectors = [
    'button:has-text("Select")',
    'button:has-text("Reserve")',
    'button:has-text("Book")',
    'a:has-text("Select")',
    '[class*="select-car"]',
    '[class*="reserve-btn"]',
  ];

  for (const sel of selectSelectors) {
    try {
      await p.click(sel, { timeout: 3000 });
      selected = true;
      break;
    } catch { /* try next */ }
  }

  if (!selected) {
    return {
      error: "Could not automatically select a car. Please visit the results page to complete booking.",
      results_url: searchResult.url,
      available_cars: searchResult.cars.slice(0, 5),
    };
  }

  await p.waitForTimeout(3000);

  // Fill in driver details
  const nameSelectors: Array<[string, string]> = [
    ['input[id*="firstName"], input[name*="firstName"]', args.first_name],
    ['input[id*="lastName"], input[name*="lastName"]', args.last_name],
    ['input[type="email"], input[id*="email"]', args.email ?? EMAIL],
    ['input[type="tel"], input[id*="phone"]', args.phone ?? ''],
  ];

  for (const [sel, val] of nameSelectors) {
    if (val) {
      try {
        await p.fill(sel, val, { timeout: 2000 });
      } catch { /* field not present */ }
    }
  }

  if (args.flight_number) {
    try {
      await p.fill('input[id*="flight"], input[name*="flight"]', args.flight_number, { timeout: 2000 });
    } catch { /* not present */ }
  }

  // Handle extras/add-ons
  if (args.extras && args.extras.length > 0) {
    for (const extra of args.extras) {
      try {
        await p.check(`input[type="checkbox"][id*="${extra.toLowerCase()}"]`, { timeout: 2000 });
      } catch { /* not found */ }
    }
  }

  // confirm === true (gate enforced in dispatch): submit the final booking.
  let submitted = false;
  const finalSubmitSelectors = [
    'button:has-text("Complete Booking")',
    'button:has-text("Confirm Reservation")',
    'button:has-text("Confirm Booking")',
    'button:has-text("Reserve Now")',
    'button:has-text("Complete Reservation")',
    'button:has-text("Book Now")',
    'button[type="submit"]',
  ];
  for (const sel of finalSubmitSelectors) {
    try {
      await p.click(sel, { timeout: 3000 });
      submitted = true;
      break;
    } catch { /* try next */ }
  }

  if (!submitted) {
    return {
      success: false,
      isError: true,
      error:
        "Could not find a final booking/confirm button on avis.com. The reservation was NOT completed. Verify on avis.com.",
      url: p.url(),
    };
  }

  await p.waitForTimeout(5000);

  // VERIFY: read a real confirmation number from the page.
  const pageContent = await p.textContent('body') ?? '';
  const confMatch = pageContent.match(
    /(?:confirmation|reservation)\s*(?:#|number|no\.?)?\s*[:#]?\s*([A-Z0-9]{6,})/i
  );

  if (confMatch && confMatch[1]) {
    return {
      success: true,
      status: "confirmed",
      confirmation_number: confMatch[1],
      message: `Avis reservation confirmed. Confirmation number: ${confMatch[1]}.`,
      url: p.url(),
    };
  }

  return {
    success: false,
    isError: true,
    error:
      "Booking was submitted but no Avis confirmation number could be read from the page. The reservation may or may NOT have completed \u2014 verify immediately on avis.com.",
    url: p.url(),
  };
}

async function cancelReservation(args: {
  confirmation_number: string;
  last_name?: string;
}): Promise<object> {
  const p = await getPage();

  // Try to cancel via the cancel page
  await p.goto(`${BASE_URL}/en/reservation/cancel`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);

  // If logged in, may have direct access
  if (!loggedIn && EMAIL && PASSWORD) {
    try {
      await ensureLoggedIn(p);
    } catch { /* proceed without login */ }
  }

  // Fill confirmation number
  const confSels = [
    'input[id*="confirm"]',
    'input[name*="confirm"]',
    'input[placeholder*="confirmation"]',
    'input[placeholder*="Confirmation"]',
  ];

  for (const sel of confSels) {
    try {
      await p.fill(sel, args.confirmation_number, { timeout: 3000 });
      break;
    } catch { /* try next */ }
  }

  // Fill last name if required
  if (args.last_name) {
    try {
      await p.fill('input[id*="lastName"], input[name*="lastName"]', args.last_name, { timeout: 2000 });
    } catch { /* not required */ }
  }

  // Submit lookup
  try {
    await p.click('button[type="submit"], button:has-text("Find"), button:has-text("Look Up")', { timeout: 3000 });
    await p.waitForTimeout(3000);
  } catch { /* no submit button */ }

  // Look for cancel button
  try {
    await p.click('button:has-text("Cancel Reservation"), button:has-text("Cancel Booking"), a:has-text("Cancel")', { timeout: 5000 });
    await p.waitForTimeout(2000);

    // Confirm cancellation
    await p.click('button:has-text("Confirm"), button:has-text("Yes, Cancel"), button:has-text("Yes")', { timeout: 3000 });
    await p.waitForTimeout(3000);

    const resultText = await p.textContent('body') ?? '';
    const cancelled = resultText.toLowerCase().includes('cancel') && resultText.toLowerCase().includes('success');

    if (cancelled) {
      return {
        success: true,
        confirmation_number: args.confirmation_number,
        status: "cancelled",
        message: `Reservation ${args.confirmation_number} cancellation confirmed by avis.com.`,
        url: p.url(),
      };
    }

    return {
      success: false,
      isError: true,
      confirmation_number: args.confirmation_number,
      error: `Cancellation of reservation ${args.confirmation_number} could not be verified. It may NOT have been cancelled. Verify on avis.com.`,
      url: p.url(),
    };
  } catch {
    return {
      success: false,
      isError: true,
      confirmation_number: args.confirmation_number,
      error: "Could not automatically cancel the reservation. It was NOT cancelled. Please cancel manually on avis.com.",
      url: p.url(),
    };
  }
}

async function getLocations(args: {
  query: string;
  airport_only?: boolean;
}): Promise<object> {
  const p = await getPage();

  await p.goto(`${BASE_URL}/en/locations`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);

  // Fill location search
  const searchSels = [
    'input[id*="location"]',
    'input[placeholder*="location"]',
    'input[placeholder*="city"]',
    'input[placeholder*="airport"]',
    'input[type="search"]',
  ];

  for (const sel of searchSels) {
    try {
      await p.fill(sel, args.query, { timeout: 3000 });
      await p.waitForTimeout(1000);
      break;
    } catch { /* try next */ }
  }

  try {
    await p.click('button:has-text("Search"), button:has-text("Find"), button[type="submit"]', { timeout: 3000 });
    await p.waitForTimeout(4000);
  } catch { /* auto-search */ }

  const locations = await p.evaluate((airportOnly) => {
    const results: Array<{
      id: string;
      name: string;
      address: string;
      city: string;
      state: string;
      phone: string;
      hours: string;
      is_airport: boolean;
      code: string;
    }> = [];

    const cardSels = [
      '[class*="location-card"]',
      '[class*="location-item"]',
      '[class*="LocationCard"]',
      '.location-result',
    ];

    let cards: NodeListOf<Element> | null = null;
    for (const sel of cardSels) {
      const found = document.querySelectorAll(sel);
      if (found.length > 0) { cards = found; break; }
    }

    if (!cards) {
      // Fallback: look for address patterns
      const addressEls = document.querySelectorAll('[class*="address"], address');
      addressEls.forEach((el, i) => {
        const parent = el.closest('li, div[class*="card"], article');
        if (parent) {
          const name = parent.querySelector('h2, h3, h4, [class*="name"]')?.textContent?.trim() ?? '';
          const addr = el.textContent?.trim() ?? '';
          const isAirport = name.toLowerCase().includes('airport') || name.toLowerCase().includes('int\'l');
          if (!airportOnly || isAirport) {
            results.push({ id: `loc-${i}`, name, address: addr, city: '', state: '', phone: '', hours: '', is_airport: isAirport, code: '' });
          }
        }
      });
      return results.slice(0, 15);
    }

    cards.forEach((card, i) => {
      const name = card.querySelector('[class*="name"], h2, h3')?.textContent?.trim() ?? '';
      const address = card.querySelector('[class*="address"]')?.textContent?.trim() ?? '';
      const city = card.querySelector('[class*="city"]')?.textContent?.trim() ?? '';
      const state = card.querySelector('[class*="state"]')?.textContent?.trim() ?? '';
      const phone = card.querySelector('[class*="phone"], a[href^="tel"]')?.textContent?.trim() ?? '';
      const hours = card.querySelector('[class*="hours"], [class*="time"]')?.textContent?.trim() ?? '';
      const code = card.getAttribute('data-code') ?? card.getAttribute('data-location-code') ?? '';
      const isAirport = name.toLowerCase().includes('airport') || name.toLowerCase().includes('int\'l') || code.length === 3;

      if (!airportOnly || isAirport) {
        results.push({ id: `loc-${i}`, name, address, city, state, phone, hours, is_airport: isAirport, code });
      }
    });

    return results.slice(0, 20);
  }, args.airport_only ?? false);

  return { query: args.query, locations, count: locations.length, url: p.url() };
}

async function getLoyaltyStatus(): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);

  // Navigate to Avis Preferred / loyalty page
  const loyaltyUrls = [
    `${BASE_URL}/en/profile/avis-preferred`,
    `${BASE_URL}/en/profile`,
    `${BASE_URL}/en/avis-preferred`,
  ];

  for (const url of loyaltyUrls) {
    try {
      await p.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await p.waitForTimeout(2000);
      break;
    } catch { /* try next */ }
  }

  const status = await p.evaluate(() => {
    const name = document.querySelector('[class*="member-name"], [class*="user-name"], h1')?.textContent?.trim();
    const tier = document.querySelector('[class*="tier"], [class*="level"], [class*="status"]')?.textContent?.trim();
    const points = document.querySelector('[class*="points"], [class*="credits"]')?.textContent?.trim();
    const memberId = document.querySelector('[class*="member-id"], [class*="preferred-id"]')?.textContent?.trim();
    const expirationDate = document.querySelector('[class*="expire"], [class*="valid"]')?.textContent?.trim();
    const rentsYtd = document.querySelector('[class*="rent"], [class*="ytd"]')?.textContent?.trim();

    const benefits: string[] = [];
    const benefitEls = document.querySelectorAll('[class*="benefit"] li, [class*="perk"] li');
    benefitEls.forEach(b => {
      const t = b.textContent?.trim();
      if (t) benefits.push(t);
    });

    return { name, tier, points, member_id: memberId, expiration: expirationDate, rentals_ytd: rentsYtd, benefits: benefits.slice(0, 10) };
  });

  return { ...status, url: p.url() };
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

const TOOLS: Tool[] = [
  {
    name: "search_cars",
    description: "Search available rental cars on avis.com by location, dates, and car class. Returns a list of available vehicles with pricing.",
    inputSchema: {
      type: "object",
      properties: {
        pickup_location: {
          type: "string",
          description: "Pickup location — city name, airport code (e.g. 'LAX'), or address",
        },
        return_location: {
          type: "string",
          description: "Return location if different from pickup (optional — defaults to pickup location)",
        },
        pickup_date: {
          type: "string",
          description: "Pickup date in YYYY-MM-DD format",
        },
        return_date: {
          type: "string",
          description: "Return date in YYYY-MM-DD format",
        },
        pickup_time: {
          type: "string",
          description: "Pickup time (e.g. '10:00 AM') — defaults to 12:00 PM",
        },
        return_time: {
          type: "string",
          description: "Return time (e.g. '3:00 PM') — defaults to 12:00 PM",
        },
        car_class: {
          type: "string",
          description: "Filter by car class: Economy, Compact, Midsize, Standard, Full-Size, SUV, Minivan, Luxury, Convertible, Truck",
        },
        driver_age: {
          type: "number",
          description: "Driver age (if under 25, young driver surcharge may apply)",
        },
      },
      required: ["pickup_location", "pickup_date", "return_date"],
    },
  },
  {
    name: "get_car_details",
    description: "Get detailed information and rates for a specific vehicle or rate code from search results.",
    inputSchema: {
      type: "object",
      properties: {
        car_id: {
          type: "string",
          description: "Car ID from search_cars results",
        },
        car_name: {
          type: "string",
          description: "Car name/model to look up from current search results",
        },
        url: {
          type: "string",
          description: "Direct URL to the vehicle or rate details page",
        },
      },
    },
  },
  {
    name: "get_reservations",
    description: "View existing Avis reservations for the logged-in account. Requires AVIS_EMAIL and AVIS_PASSWORD environment variables.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "create_reservation",
    description: "Book a rental car on avis.com. This is a paid, committing action. Requires confirm:true to actually submit the booking; otherwise returns a preview only. Requires AVIS_EMAIL and AVIS_PASSWORD for account booking or can proceed as guest.",
    inputSchema: {
      type: "object",
      properties: {
        confirm: {
          type: "boolean",
          description: "Must be true to actually submit the booking. If false or omitted, returns a preview only and does NOT book.",
          default: false,
        },
        pickup_location: {
          type: "string",
          description: "Pickup location — city name or airport code",
        },
        return_location: {
          type: "string",
          description: "Return location if different from pickup",
        },
        pickup_date: {
          type: "string",
          description: "Pickup date in YYYY-MM-DD format",
        },
        return_date: {
          type: "string",
          description: "Return date in YYYY-MM-DD format",
        },
        pickup_time: {
          type: "string",
          description: "Pickup time (e.g. '10:00 AM')",
        },
        return_time: {
          type: "string",
          description: "Return time (e.g. '3:00 PM')",
        },
        car_class: {
          type: "string",
          description: "Preferred car class",
        },
        first_name: {
          type: "string",
          description: "Driver first name",
        },
        last_name: {
          type: "string",
          description: "Driver last name",
        },
        email: {
          type: "string",
          description: "Driver email (defaults to AVIS_EMAIL env var)",
        },
        phone: {
          type: "string",
          description: "Driver phone number",
        },
        flight_number: {
          type: "string",
          description: "Arriving flight number (optional)",
        },
        extras: {
          type: "array",
          items: { type: "string" },
          description: "Optional add-ons to include (e.g. ['gps', 'child_seat', 'insurance'])",
        },
      },
      required: ["pickup_location", "pickup_date", "return_date", "first_name", "last_name"],
    },
  },
  {
    name: "cancel_reservation",
    description: "Cancel an existing Avis rental reservation by confirmation number. This is an irreversible action. Requires confirm:true to actually cancel; otherwise returns a preview only.",
    inputSchema: {
      type: "object",
      properties: {
        confirmation_number: {
          type: "string",
          description: "Avis reservation confirmation number",
        },
        last_name: {
          type: "string",
          description: "Last name on the reservation (may be required without login)",
        },
        confirm: {
          type: "boolean",
          description: "Must be true to actually cancel. If false or omitted, returns a preview only and does NOT cancel.",
          default: false,
        },
      },
      required: ["confirmation_number"],
    },
  },
  {
    name: "get_locations",
    description: "Search for Avis rental car locations by city, airport, or address.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query — city name, airport code, or address",
        },
        airport_only: {
          type: "boolean",
          description: "Return only airport locations (default: false)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_loyalty_status",
    description: "Check Avis Preferred membership status, tier level, points balance, and benefits. Requires AVIS_EMAIL and AVIS_PASSWORD.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

// ─── MCP server ───────────────────────────────────────────────────────────────

const server = new Server(
  { name: "mcp-avis", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result: object;

    switch (name) {
      case "search_cars":
        result = await searchCars(args as Parameters<typeof searchCars>[0]);
        break;
      case "get_car_details":
        result = await getCarDetails(args as Parameters<typeof getCarDetails>[0]);
        break;
      case "get_reservations":
        result = await getReservations();
        break;
      case "create_reservation":
        if ((args as { confirm?: boolean })?.confirm !== true) {
          const a = args as Record<string, unknown>;
          result = {
            preview: true,
            action: "create_reservation",
            message:
              "PREVIEW ONLY. This WOULD book an Avis rental car and may charge you. No reservation has been made. Re-run with confirm:true to actually book.",
            pickup_location: a.pickup_location,
            return_location: a.return_location ?? a.pickup_location,
            pickup_date: a.pickup_date,
            return_date: a.return_date,
            car_class: a.car_class,
            driver: `${a.first_name ?? ""} ${a.last_name ?? ""}`.trim(),
            extras: a.extras ?? [],
          };
          break;
        }
        result = await createReservation(args as Parameters<typeof createReservation>[0]);
        break;
      case "cancel_reservation":
        if ((args as { confirm?: boolean })?.confirm !== true) {
          const a = args as Record<string, unknown>;
          result = {
            preview: true,
            action: "cancel_reservation",
            confirmation_number: a.confirmation_number,
            message:
              `PREVIEW ONLY. This WOULD cancel Avis reservation ${a.confirmation_number}. This is irreversible. No cancellation has been performed. Re-run with confirm:true to actually cancel.`,
          };
          break;
        }
        result = await cancelReservation(args as Parameters<typeof cancelReservation>[0]);
        break;
      case "get_locations":
        result = await getLocations(args as Parameters<typeof getLocations>[0]);
        break;
      case "get_loyalty_status":
        result = await getLoyaltyStatus();
        break;
      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [{ type: "text", text: `Error: ${message}` }],
      isError: true,
    };
  }
});

// ─── Startup ──────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.on("SIGINT", async () => {
    if (browser) await browser.close();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    if (browser) await browser.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
