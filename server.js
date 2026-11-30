const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL = 8 * 60 * 60 * 1000;
const SESSION_COOKIE = "maison_session";
const sessions = new Map();
const loginAttempts = new Map();
const collections = new Set(["books", "authors", "genres", "users"]);
const dataFiles = {
  books: "livres.json",
  authors: "auteurs.json",
  genres: "genres.json",
  users: "utilisateurs.json"
};
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".php": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};
let mutationQueue = Promise.resolve();

function dataPath(collection) {
  if (!collections.has(collection)) throw new Error("Collection inconnue");
  return path.join(DATA_DIR, dataFiles[collection]);
}

async function readCollection(collection) {
  try {
    const raw = await fs.readFile(dataPath(collection), "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error(`Le fichier ${dataFiles[collection]} doit contenir une liste.`);
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeCollection(collection, entries) {
  const target = dataPath(collection);
  const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, target);
}

function serializeMutations(operation) {
  const result = mutationQueue.then(operation);
  mutationQueue = result.catch(() => {});
  return result;
}

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers
  });
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(Object.assign(new Error("La requête est trop volumineuse."), { status: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Le corps de la requête doit être un JSON valide."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function cookieValue(request, name) {
  const cookies = (request.headers.cookie || "").split(";");
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;
    if (cookie.slice(0, separator).trim() === name) {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    }
  }
  return "";
}

function getSession(request) {
  const token = cookieValue(request, SESSION_COOKIE);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return session;
}

function setSessionCookie(response, token, maxAge) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`
  );
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(`${salt}:${derivedKey.toString("hex")}`);
    });
  });
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string" || !storedHash.includes(":")) return false;
  const [salt, expectedHex] = storedHash.split(":");
  const expected = Buffer.from(expectedHex || "", "hex");
  if (expected.length !== 64) return false;
  const actual = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
  return crypto.timingSafeEqual(actual, expected);
}

function cleanUser(user) {
  const { passwordHash, favoriteBookId, ...safeUser } = user;
  return safeUser;
}

function cleanText(value, field, maximum = 5000, optional = false) {
  if (typeof value !== "string") {
    if (optional && (value === undefined || value === null)) return "";
    throw Object.assign(new Error(`Le champ « ${field} » est obligatoire.`), { status: 400 });
  }
  const text = value.trim();
  if ((!text && !optional) || text.length > maximum) {
    throw Object.assign(new Error(`Le champ « ${field} » doit contenir entre 1 et ${maximum} caractères.`), { status: 400 });
  }
  return text;
}

function cleanYear(value, field, optional = false) {
  if (optional && (value === "" || value === null || value === undefined)) return null;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1 || year > 2200) {
    throw Object.assign(new Error(`Le champ « ${field} » doit être une année valide.`), { status: 400 });
  }
  return year;
}

function cleanCover(value) {
  const cover = cleanText(value, "couverture", 1000, true);
  if (!cover) return "";
  if (cover.startsWith("/")) return cover;
  try {
    const url = new URL(cover);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {}
  throw Object.assign(new Error("La couverture doit être une URL HTTP(S) ou un chemin local."), { status: 400 });
}

async function normalizeRecord(collection, body, current = null) {
  const existing = current || {};
  if (collection === "books") {
    const authorId = cleanText(body.authorId ?? existing.authorId, "auteur", 100);
    const genreId = cleanText(body.genreId ?? existing.genreId, "genre", 100);
    const [authors, genres] = await Promise.all([readCollection("authors"), readCollection("genres")]);
    if (!authors.some(author => author.id === authorId)) throw Object.assign(new Error("Cet auteur n'existe pas."), { status: 400 });
    if (!genres.some(genre => genre.id === genreId)) throw Object.assign(new Error("Ce genre n'existe pas."), { status: 400 });
    return {
      ...existing,
      title: cleanText(body.title ?? existing.title, "titre", 200),
      authorId,
      genreId,
      year: cleanYear(body.year ?? existing.year, "année", true),
      isbn: cleanText(body.isbn ?? existing.isbn ?? "", "ISBN", 40, true),
      description: cleanText(body.description ?? existing.description ?? "", "description", 5000, true),
      cover: cleanCover(body.cover ?? existing.cover ?? ""),
      available: typeof body.available === "boolean" ? body.available : (existing.available ?? true)
    };
  }
  if (collection === "authors") {
    return {
      ...existing,
      name: cleanText(body.name ?? existing.name, "nom", 160),
      country: cleanText(body.country ?? existing.country ?? "", "pays", 100, true),
      birthYear: cleanYear(body.birthYear ?? existing.birthYear, "année de naissance", true),
      bio: cleanText(body.bio ?? existing.bio ?? "", "biographie", 3000, true)
    };
  }
  if (collection === "genres") {
    const color = cleanText(body.color ?? existing.color ?? "#b98258", "couleur", 7);
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw Object.assign(new Error("La couleur doit être un code hexadécimal valide."), { status: 400 });
    return {
      ...existing,
      name: cleanText(body.name ?? existing.name, "nom", 100),
      description: cleanText(body.description ?? existing.description ?? "", "description", 500, true),
      color
    };
  }
  const username = cleanText(body.username ?? existing.username, "identifiant", 40).toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw Object.assign(new Error("L'identifiant doit comporter 3 à 40 caractères (lettres, chiffres, point, tiret ou soulignement)."), { status: 400 });
  }
  const email = cleanText(body.email ?? existing.email ?? "", "courriel", 160, true);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error("L'adresse courriel n'est pas valide."), { status: 400 });
  }
  const password = body.password;
  let passwordHash = existing.passwordHash;
  if (typeof password === "string" && password.length) {
    if (password.length < 10 || password.length > 200) {
      throw Object.assign(new Error("Le mot de passe doit comporter au moins 10 caractères."), { status: 400 });
    }
    passwordHash = await hashPassword(password);
  } else if (!existing.id) {
    throw Object.assign(new Error("Un mot de passe d'au moins 10 caractères est obligatoire."), { status: 400 });
  }
  return {
    ...existing,
    username,
    email,
    role: body.role === "admin" ? "admin" : (body.role === "user" ? "user" : (existing.role || "user")),
    passwordHash
  };
}

function isSafeMutationOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

async function handleApi(request, response, url) {
  const [, api, collection, id, action] = url.pathname.split("/");
  if (api !== "api") return false;

  if (request.method === "GET" && url.pathname === "/api/session") {
    const session = getSession(request);
    return sendJson(response, 200, { user: session ? { username: session.username, role: session.role } : null });
  }

  if (request.method === "POST" && url.pathname === "/api/login") {
    const address = request.socket.remoteAddress || "unknown";
    const attempt = loginAttempts.get(address) || { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    if (attempt.resetAt <= Date.now()) {
      attempt.count = 0;
      attempt.resetAt = Date.now() + 15 * 60 * 1000;
    }
    if (attempt.count >= 10) return sendJson(response, 429, { error: "Trop de tentatives. Réessayez dans quelques minutes." });
    const body = await readBody(request);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const requestedRole = body.role === "admin" ? "admin" : body.role === "user" ? "user" : "";
    const users = await readCollection("users");
    const user = users.find(entry => entry.username.toLowerCase() === username);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      attempt.count += 1;
      loginAttempts.set(address, attempt);
      return sendJson(response, 401, { error: "Identifiant ou mot de passe incorrect." });
    }
    if (!requestedRole || user.role !== requestedRole) {
      return sendJson(response, 403, {
        error: requestedRole === "admin"
          ? "Ce compte n'a pas les droits administrateur."
          : "Ce compte n'est pas un compte lecteur."
      });
    }
    loginAttempts.delete(address);
    sessions.delete(cookieValue(request, SESSION_COOKIE));
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { userId: user.id, username: user.username, role: user.role, expiresAt: Date.now() + SESSION_TTL });
    setSessionCookie(response, token, SESSION_TTL / 1000);
    return sendJson(response, 200, { user: { username: user.username, role: user.role } });
  }

  if (request.method === "POST" && url.pathname === "/api/logout") {
    const token = cookieValue(request, SESSION_COOKIE);
    sessions.delete(token);
    setSessionCookie(response, "", 0);
    return sendJson(response, 200, { ok: true });
  }

  const session = getSession(request);
  if (request.method !== "GET" && !isSafeMutationOrigin(request)) {
    return sendJson(response, 403, { error: "Origine de requête non autorisée." });
  }

  if (url.pathname === "/api/favorite") {
    if (!session) return sendJson(response, 401, { error: "Connectez-vous pour gérer vos coups de cœur." });
    if (request.method === "GET") {
      const user = (await readCollection("users")).find(entry => entry.id === session.userId);
      return sendJson(response, 200, { bookId: user?.favoriteBookId || null });
    }
    if (request.method === "PUT") {
      const body = await readBody(request);
      if (body.bookId !== null && typeof body.bookId !== "string") {
        return sendJson(response, 400, { error: "Le livre favori doit être un identifiant valide ou nul." });
      }
      return serializeMutations(async () => {
        const users = await readCollection("users");
        const user = users.find(entry => entry.id === session.userId);
        if (!user) return sendJson(response, 404, { error: "Utilisateur introuvable." });
        if (body.bookId !== null && !(await readCollection("books")).some(book => book.id === body.bookId)) {
          return sendJson(response, 404, { error: "Livre introuvable." });
        }
        user.favoriteBookId = body.bookId;
        await writeCollection("users", users);
        return sendJson(response, 200, { bookId: user.favoriteBookId });
      });
    }
    return sendJson(response, 405, { error: "Méthode non autorisée." });
  }

  if (!collections.has(collection)) return sendJson(response, 404, { error: "Ressource introuvable." });
  if (collection === "users" && request.method === "GET" && (!session || session.role !== "admin")) {
    return sendJson(response, 403, { error: "La liste des utilisateurs est réservée à l'administration." });
  }
  if (request.method !== "GET" && (!session || session.role !== "admin")) {
    return sendJson(response, 403, { error: "Réservé à l'administration." });
  }

  if (request.method === "GET" && !id) {
    const records = await readCollection(collection);
    return sendJson(response, 200, collection === "users" ? records.map(cleanUser) : records);
  }

  if (collection === "users" && request.method === "GET" && id) {
    const user = (await readCollection("users")).find(entry => entry.id === id);
    return user ? sendJson(response, 200, cleanUser(user)) : sendJson(response, 404, { error: "Utilisateur introuvable." });
  }

  if (request.method === "POST" && !id) {
    const body = await readBody(request);
    return serializeMutations(async () => {
      const records = await readCollection(collection);
      const record = await normalizeRecord(collection, body);
      if (collection === "users" && records.some(entry => entry.username.toLowerCase() === record.username)) {
        return sendJson(response, 409, { error: "Cet identifiant existe déjà." });
      }
      record.id = `${collection === "books" ? "livre" : collection === "authors" ? "auteur" : collection === "genres" ? "genre" : "user"}-${crypto.randomUUID()}`;
      records.push(record);
      await writeCollection(collection, records);
      return sendJson(response, 201, collection === "users" ? cleanUser(record) : record);
    });
  }

  if (request.method === "PUT" && id) {
    const body = await readBody(request);
    return serializeMutations(async () => {
      const records = await readCollection(collection);
      const index = records.findIndex(entry => entry.id === id);
      if (index < 0) return sendJson(response, 404, { error: "Enregistrement introuvable." });
      const record = await normalizeRecord(collection, body, records[index]);
      if (collection === "users" && records.some((entry, entryIndex) => entryIndex !== index && entry.username.toLowerCase() === record.username)) {
        return sendJson(response, 409, { error: "Cet identifiant existe déjà." });
      }
      if (collection === "users" && record.id === session.userId && record.role !== "admin") {
        return sendJson(response, 400, { error: "Vous ne pouvez pas retirer votre propre rôle administrateur." });
      }
      records[index] = record;
      await writeCollection(collection, records);
      if (collection === "users") {
        for (const [token, activeSession] of sessions) {
          if (activeSession.userId === id) sessions.delete(token);
        }
      }
      return sendJson(response, 200, collection === "users" ? cleanUser(record) : record);
    });
  }

  if (request.method === "DELETE" && id) {
    return serializeMutations(async () => {
      const records = await readCollection(collection);
      const record = records.find(entry => entry.id === id);
      if (!record) return sendJson(response, 404, { error: "Enregistrement introuvable." });
      if (collection === "authors" && (await readCollection("books")).some(book => book.authorId === id)) {
        return sendJson(response, 409, { error: "Impossible de supprimer cet auteur : des livres lui sont encore associés." });
      }
      if (collection === "genres" && (await readCollection("books")).some(book => book.genreId === id)) {
        return sendJson(response, 409, { error: "Impossible de supprimer ce genre : des livres lui sont encore associés." });
      }
      if (collection === "users" && record.id === session.userId) {
        return sendJson(response, 400, { error: "Vous ne pouvez pas supprimer votre propre compte." });
      }
      if (collection === "users" && record.role === "admin" && records.filter(user => user.role === "admin").length <= 1) {
        return sendJson(response, 400, { error: "La bibliothèque doit conserver au moins un administrateur." });
      }
      await writeCollection(collection, records.filter(entry => entry.id !== id));
      if (collection === "users") {
        for (const [token, activeSession] of sessions) {
          if (activeSession.userId === id) sessions.delete(token);
        }
      }
      return sendJson(response, 200, { ok: true });
    });
  }

  if (action) return sendJson(response, 404, { error: "Ressource introuvable." });
  return sendJson(response, 405, { error: "Méthode non autorisée." });
}

async function serveStatic(request, response, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400).end("Requête invalide");
    return;
  }
  const isEntryPoint = pathname === "/" || pathname === "/index.html";
  const resolved = isEntryPoint
    ? path.join(ROOT, "index.html")
    : path.resolve(PUBLIC_DIR, pathname.replace(/^\/+/, ""));
  if (!isEntryPoint && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    response.writeHead(403).end("Accès refusé");
    return;
  }
  try {
    const content = await fs.readFile(resolved);
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(resolved)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") response.writeHead(404).end("Introuvable");
    else throw error;
  }
}

async function initialize() {
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  for (const collection of collections) {
    try {
      await fs.access(dataPath(collection));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await writeCollection(collection, []);
    }
  }
  const users = await readCollection("users");
  if (!users.some(user => user.role === "admin")) {
    users.push({
      id: `user-${crypto.randomUUID()}`,
      username: "admin",
      email: "",
      role: "admin",
      passwordHash: await hashPassword(process.env.ADMIN_PASSWORD || "Bibliotheque!2026")
    });
    await writeCollection("users", users);
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
    } else {
      await serveStatic(request, response, url);
    }
  } catch (error) {
    console.error(error);
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : "Une erreur interne est survenue." });
    else response.destroy();
  }
});

initialize().then(() => {
  server.listen(PORT, () => {
    console.log(`La Maison des pages est disponible sur http://localhost:${PORT}`);
  });
}).catch(error => {
  console.error("Impossible d'initialiser les données locales :", error);
  process.exitCode = 1;
});

setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
  for (const [address, attempt] of loginAttempts) if (attempt.resetAt <= now) loginAttempts.delete(address);
}, 60_000).unref();

