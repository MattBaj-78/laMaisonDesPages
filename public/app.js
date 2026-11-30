const state = {
  books: [],
  authors: [],
  genres: [],
  users: [],
  user: null,
  favoriteBookId: null,
  pendingFavoriteBookId: null,
  activeCollection: "books",
  editingId: null,
  loginRole: "user"
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const labels = { books: "livre", authors: "auteur", genres: "genre", users: "utilisateur" };
const plurals = { books: "Livres", authors: "Auteurs", genres: "Genres", users: "Utilisateurs" };
const symbols = ["✳", "⌁", "❋", "✺", "⌘", "✧"];

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function alphabetical(records, field) {
  return [...records].sort((a, b) =>
    String(a[field] || "").localeCompare(String(b[field] || ""), "fr", { numeric: true, sensitivity: "base" })
  );
}

function safeImageUrl(value) {
  if (!value) return "";
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Une erreur est survenue (${response.status}).`);
  return result;
}

function toast(message, error = false) {
  const element = document.createElement("div");
  element.className = `toast${error ? " error" : ""}`;
  element.textContent = message;
  $("#toast-region").append(element);
  window.setTimeout(() => element.remove(), 3900);
}

function updateStats() {
  $("#stat-books").textContent = String(state.books.length).padStart(2, "0");
  $("#stat-authors").textContent = String(state.authors.length).padStart(2, "0");
  $("#stat-genres").textContent = String(state.genres.length).padStart(2, "0");
  $("#authors-count").textContent = `${state.authors.length} plumes dans la collection`;
  const select = $("#genre-filter");
  const chosen = select.value;
  select.innerHTML = `<option value="">Tous les univers</option>${alphabetical(state.genres, "name").map(genre =>
    `<option value="${escapeHtml(genre.id)}">${escapeHtml(genre.name)}</option>`
  ).join("")}`;
  if (state.genres.some(genre => genre.id === chosen)) select.value = chosen;
  const authorSelect = $("#author-filter");
  const chosenAuthor = authorSelect.value;
  authorSelect.innerHTML = `<option value="">Tous les auteurs</option>${alphabetical(state.authors, "name").map(author =>
    `<option value="${escapeHtml(author.id)}">${escapeHtml(author.name)}</option>`
  ).join("")}`;
  if (state.authors.some(author => author.id === chosenAuthor)) authorSelect.value = chosenAuthor;
}

function renderBooks() {
  const query = $("#book-search").value.trim().toLocaleLowerCase("fr");
  const genreId = $("#genre-filter").value;
  const authorId = $("#author-filter").value;
  const availability = $("#availability-filter").value;
  const filtered = alphabetical(state.books.filter(book => {
    const author = state.authors.find(entry => entry.id === book.authorId);
    const genre = state.genres.find(entry => entry.id === book.genreId);
    const haystack = [book.title, book.description, book.isbn, author?.name, genre?.name].join(" ").toLocaleLowerCase("fr");
    return (!query || haystack.includes(query))
      && (!genreId || book.genreId === genreId)
      && (!authorId || book.authorId === authorId)
      && (availability === "" || String(Boolean(book.available)) === availability);
  }), "title");
  $("#results-count").textContent = `${filtered.length} ${filtered.length > 1 ? "livres" : "livre"} dans la collection`;
  $("#book-grid").innerHTML = filtered.map((book, index) => {
    const author = state.authors.find(entry => entry.id === book.authorId);
    const genre = state.genres.find(entry => entry.id === book.genreId);
    const image = safeImageUrl(book.cover);
    const cover = image
      ? `<img src="${escapeHtml(image)}" alt="Couverture de ${escapeHtml(book.title)}" loading="lazy" referrerpolicy="no-referrer"><div class="cover-placeholder" hidden><span>${escapeHtml(book.title)}</span><small>${escapeHtml(author?.name || "La Maison des pages")}</small></div>`
      : `<div class="cover-placeholder"><span>${escapeHtml(book.title)}</span><small>${escapeHtml(author?.name || "La Maison des pages")}</small></div>`;
    const isFavorite = state.favoriteBookId === book.id;
    return `<article class="book-card">
      <div class="cover-wrap">${cover}<button class="favorite-toggle${isFavorite ? " selected" : ""}" type="button" data-favorite="${escapeHtml(book.id)}" aria-label="${isFavorite ? "Retirer ce livre de" : "Choisir ce livre comme"} votre coup de cœur" aria-pressed="${isFavorite}" title="${isFavorite ? "Retirer des" : "Choisir comme"} coups de cœur">${isFavorite ? "♥" : "♡"}</button><span class="cover-badge${book.available ? "" : " unavailable"}">${book.available ? "Disponible" : "Déjà emprunté"}</span><span class="cover-number">${String(index + 1).padStart(2, "0")}</span></div>
      <div class="book-info"><span class="book-genre">${escapeHtml(genre?.name || "Sans genre")}</span><h3>${escapeHtml(book.title)}</h3><div class="book-author">par ${escapeHtml(author?.name || "Auteur inconnu")}</div>
      <div class="book-bottom"><span>${book.year ? escapeHtml(book.year) : "Année inconnue"}</span><span>${book.isbn ? `ISBN ${escapeHtml(book.isbn)}` : "Une histoire à découvrir"}</span></div></div>
    </article>`;
  }).join("");
  $$("#book-grid img").forEach(image => image.addEventListener("error", () => {
    image.hidden = true;
    image.nextElementSibling.hidden = false;
  }, { once: true }));
  $("#books-empty").hidden = filtered.length !== 0;
  $("#book-grid").hidden = filtered.length === 0;
}

function renderAuthors() {
  $("#author-grid").innerHTML = alphabetical(state.authors, "name").map(author => {
    const initials = author.name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toLocaleUpperCase("fr");
    const works = state.books.filter(book => book.authorId === author.id).length;
    return `<article class="author-card"><div class="author-monogram">${escapeHtml(initials)}</div><div class="author-copy"><span class="author-country">${escapeHtml(author.country || "Plume de la maison")}${author.birthYear ? ` · NÉ·E EN ${escapeHtml(author.birthYear)}` : ""}</span><h3><button class="author-filter-link" type="button" data-author="${escapeHtml(author.id)}">${escapeHtml(author.name)}</button></h3><p>${escapeHtml(author.bio || "Une plume à découvrir au fil de ses histoires.")}</p><p class="author-work-count">${works} ${works > 1 ? "livres dans la collection" : "livre dans la collection"}</p></div></article>`;
  }).join("");
}

function renderGenres() {
  $("#genre-grid").innerHTML = alphabetical(state.genres, "name").map((genre, index) => {
    const count = state.books.filter(book => book.genreId === genre.id).length;
    return `<button type="button" class="genre-card" data-genre="${escapeHtml(genre.id)}" style="--genre-color:${escapeHtml(genre.color || "#b87553")}">
      <span class="genre-top"><span class="genre-index">0${index + 1} / 0${state.genres.length}</span><span class="genre-icon" aria-hidden="true">${symbols[index % symbols.length]}</span></span>
      <h3>${escapeHtml(genre.name)}</h3><p>${escapeHtml(genre.description || "")} · ${count} ${count > 1 ? "livres" : "livre"}</p><span class="genre-arrow" aria-hidden="true">↗</span>
    </button>`;
  }).join("");
}

function renderAdminStats() {
  const items = [
    ["books", "livres dans la collection"],
    ["authors", "auteurs représentés"],
    ["genres", "univers littéraires"],
    ["users", "comptes utilisateurs"]
  ];
  $("#admin-stats").innerHTML = items.map(([collection, text]) =>
    `<div class="admin-stat"><strong>${state[collection].length}</strong><span>${text}</span></div>`
  ).join("");
  for (const collection of Object.keys(plurals)) {
    const count = $(`#tab-count-${collection}`);
    if (count) count.textContent = state[collection].length;
  }
}

const columns = {
  books: [
    { title: "Titre", value: record => `<span class="record-title">${escapeHtml(record.title)}</span>` },
    { title: "Auteur", value: record => escapeHtml(state.authors.find(item => item.id === record.authorId)?.name || "—") },
    { title: "Genre", value: record => escapeHtml(state.genres.find(item => item.id === record.genreId)?.name || "—") },
    { title: "Année", value: record => escapeHtml(record.year || "—") },
    { title: "Disponibilité", value: record => `<span class="availability-pill${record.available ? "" : " no"}">${record.available ? "Disponible" : "Emprunté"}</span>` }
  ],
  authors: [
    { title: "Nom", value: record => `<span class="record-title">${escapeHtml(record.name)}</span>` },
    { title: "Pays", value: record => escapeHtml(record.country || "—") },
    { title: "Naissance", value: record => escapeHtml(record.birthYear || "—") },
    { title: "Livres", value: record => state.books.filter(book => book.authorId === record.id).length }
  ],
  genres: [
    { title: "Nom", value: record => `<span class="record-title">${escapeHtml(record.name)}</span>` },
    { title: "Description", value: record => escapeHtml(record.description || "—") },
    { title: "Livres", value: record => state.books.filter(book => book.genreId === record.id).length }
  ],
  users: [
    { title: "Identifiant", value: record => `<span class="record-title">${escapeHtml(record.username)}</span>` },
    { title: "Courriel", value: record => escapeHtml(record.email || "—") },
    { title: "Rôle", value: record => `<span class="role-pill${record.role === "admin" ? " admin" : ""}">${record.role === "admin" ? "Administrateur" : "Utilisateur"}</span>` }
  ]
};

function renderAdminTable() {
  const collection = state.activeCollection;
  const search = $("#admin-search").value.trim().toLocaleLowerCase("fr");
  const entries = state[collection].filter(record => JSON.stringify(record).toLocaleLowerCase("fr").includes(search));
  const sortField = { books: "title", authors: "name", genres: "name" }[collection];
  const sortedEntries = sortField ? alphabetical(entries, sortField) : entries;
  const headings = columns[collection].map(column => `<th>${column.title}</th>`).join("");
  $("#admin-thead").innerHTML = `<tr>${headings}<th>Actions</th></tr>`;
  $("#admin-tbody").innerHTML = sortedEntries.map(record =>
    `<tr data-id="${escapeHtml(record.id)}">${columns[collection].map(column => `<td>${column.value(record)}</td>`).join("")}
      <td><div class="row-actions"><button class="row-action" type="button" data-action="edit">Modifier</button><button class="row-action delete" type="button" data-action="delete">Supprimer</button></div></td></tr>`
  ).join("");
  $("#admin-empty").hidden = entries.length !== 0;
}

function renderAll() {
  updateStats();
  renderBooks();
  renderAuthors();
  renderGenres();
  if (state.user?.role === "admin") {
    renderAdminStats();
    renderAdminTable();
  }
}

function setAuthenticatedUser(user) {
  state.user = user;
  if (!user) state.favoriteBookId = null;
  const isAdmin = user?.role === "admin";
  const isReader = user?.role === "user";
  $("#administration").hidden = !isAdmin;
  $(".admin-trigger").hidden = !isAdmin;
  $$(".reader-login-trigger").forEach(button => { button.hidden = Boolean(user); });
  $$(".admin-login-trigger").forEach(button => { button.hidden = isAdmin; });
  $(".reader-logout").hidden = !isReader;
  $("#session-identity").hidden = !user;
  $("#session-identity").textContent = user ? `${isAdmin ? "Administration" : "Lecteur"} · ${user.username}` : "";
  if (isAdmin) {
    $("#admin-name").textContent = user.username;
    renderAll();
  }
}

function openLogin(role) {
  state.loginRole = role;
  $("#login-error").textContent = "";
  $("#login-title").innerHTML = role === "admin" ? "Espace <em>administrateur.</em>" : "Espace <em>lecteur.</em>";
  $("#login-intro").textContent = role === "admin"
    ? "Connectez-vous pour gérer les livres, les auteurs, les genres et les comptes."
    : "Connectez-vous à votre compte lecteur pour retrouver la bibliothèque en consultation.";
  $("#login-submit-label").innerHTML = role === "admin" ? "Accéder à l’administration <span>↗</span>" : "Entrer dans la bibliothèque <span>↗</span>";
  $("#login-footnote").textContent = role === "admin"
    ? "Accès réservé à l'équipe d'administration."
    : "Les comptes lecteurs sont créés par l'administration.";
  $("#login-dialog").showModal();
}

function field(name, label, options = {}) {
  const { type = "text", value = "", required = false, full = false, placeholder = "", choices = [], min, max } = options;
  const className = `form-field${full ? " full" : ""}`;
  const requiredText = required ? "required" : "";
  if (type === "textarea") {
    return `<label class="${className}">${label}<textarea name="${name}" rows="${options.rows || 3}" ${requiredText} placeholder="${escapeHtml(placeholder)}">${escapeHtml(value)}</textarea></label>`;
  }
  if (type === "select") {
    return `<label class="${className}">${label}<select name="${name}" ${requiredText}>${choices.map(choice => `<option value="${escapeHtml(choice.value)}"${String(choice.value) === String(value) ? " selected" : ""}>${escapeHtml(choice.label)}</option>`).join("")}</select></label>`;
  }
  if (type === "checkbox") {
    return `<label class="${className} checkbox-field"><input type="checkbox" name="${name}"${value ? " checked" : ""}><span>${label}</span></label>`;
  }
  return `<label class="${className}">${label}<input type="${type}" name="${name}" value="${escapeHtml(value)}" ${requiredText} placeholder="${escapeHtml(placeholder)}"${min ? ` min="${min}"` : ""}${max ? ` max="${max}"` : ""}></label>`;
}

function recordFields(record = {}) {
  switch (state.activeCollection) {
    case "books":
      return field("title", "Titre", { value: record.title, required: true, full: true, placeholder: "Le titre du livre" })
        + field("authorId", "Auteur", { type: "select", value: record.authorId, required: true, choices: state.authors.map(author => ({ value: author.id, label: author.name })) })
        + field("genreId", "Genre", { type: "select", value: record.genreId, required: true, choices: state.genres.map(genre => ({ value: genre.id, label: genre.name })) })
        + field("year", "Année de publication", { type: "number", value: record.year || "", min: 1, max: 2200 })
        + field("isbn", "ISBN", { value: record.isbn, placeholder: "978-…" })
        + field("cover", "URL de couverture", { type: "url", value: record.cover, full: true, placeholder: "https://… ou /images/…" })
        + field("description", "Résumé", { type: "textarea", value: record.description, full: true, placeholder: "Quelques mots sur cette histoire…", rows: 4 })
        + field("available", "Disponible au prêt", { type: "checkbox", value: record.available ?? true, full: true });
    case "authors":
      return field("name", "Nom complet", { value: record.name, required: true, full: true, placeholder: "Prénom Nom" })
        + field("country", "Pays", { value: record.country, placeholder: "France" })
        + field("birthYear", "Année de naissance", { type: "number", value: record.birthYear || "", min: 1, max: 2200 })
        + field("bio", "Biographie", { type: "textarea", value: record.bio, full: true, rows: 4, placeholder: "Quelques lignes sur l'auteur…" });
    case "genres":
      return field("name", "Nom du genre", { value: record.name, required: true, full: true, placeholder: "Roman d'aventure" })
        + field("color", "Couleur de l'univers", { type: "color", value: record.color || "#b87553" })
        + field("description", "Description", { type: "textarea", value: record.description, full: true, rows: 3, placeholder: "L'esprit de cet univers…" });
    default:
      return field("username", "Identifiant", { value: record.username, required: true, placeholder: "minimum 3 caractères" })
        + field("email", "Courriel", { type: "email", value: record.email, placeholder: "nom@exemple.fr" })
        + field("password", record.id ? "Nouveau mot de passe (facultatif)" : "Mot de passe", { type: "password", required: !record.id, full: true, placeholder: "10 caractères minimum" })
        + field("role", "Rôle", { type: "select", value: record.role || "user", full: true, choices: [{ value: "user", label: "Utilisateur" }, { value: "admin", label: "Administrateur" }] });
  }
}

function openRecordDialog(record = null) {
  if (state.activeCollection === "books" && (!state.authors.length || !state.genres.length)) {
    toast("Ajoutez au moins un auteur et un genre avant de créer un livre.", true);
    return;
  }
  state.editingId = record?.id || null;
  $("#record-title").innerHTML = record
    ? `Modifier <em>${escapeHtml(labels[state.activeCollection])}.</em>`
    : `Ajouter <em>${escapeHtml(labels[state.activeCollection])}.</em>`;
  $("#record-fields").innerHTML = recordFields(record || {});
  $("#record-error").textContent = "";
  $("#record-dialog").showModal();
}

async function refreshCollections() {
  const collections = ["books", "authors", "genres"];
  const results = await Promise.all(collections.map(collection => api(`/api/${collection}`)));
  collections.forEach((collection, index) => { state[collection] = results[index]; });
  if (state.user?.role === "admin") state.users = await api("/api/users");
  renderAll();
}

function setupEvents() {
  $("#book-search").addEventListener("input", renderBooks);
  $("#genre-filter").addEventListener("change", renderBooks);
  $("#author-filter").addEventListener("change", renderBooks);
  $("#availability-filter").addEventListener("change", renderBooks);
  $("[data-reset-filters]").addEventListener("click", () => {
    $("#book-search").value = "";
    $("#genre-filter").value = "";
    $("#author-filter").value = "";
    $("#availability-filter").value = "";
    renderBooks();
  });
  $("[data-show-all]").addEventListener("click", () => {
    $("#book-search").value = "";
    $("#genre-filter").value = "";
    $("#author-filter").value = "";
    $("#availability-filter").value = "";
    renderBooks();
  });
  $(".search-toggle").addEventListener("click", () => {
    $("#book-search").focus();
    $("#catalogue").scrollIntoView({ behavior: "smooth" });
  });
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      $("#book-search").focus();
      $("#catalogue").scrollIntoView({ behavior: "smooth" });
    }
  });
  $("#genre-grid").addEventListener("click", event => {
    const card = event.target.closest("[data-genre]");
    if (!card) return;
    $("#genre-filter").value = card.dataset.genre;
    $("#author-filter").value = "";
    $("#book-search").value = "";
    $("#availability-filter").value = "";
    renderBooks();
    $("#catalogue").scrollIntoView({ behavior: "smooth" });
  });
  $("#author-grid").addEventListener("click", event => {
    const button = event.target.closest("[data-author]");
    if (!button) return;
    $("#author-filter").value = button.dataset.author;
    $("#genre-filter").value = "";
    $("#book-search").value = "";
    $("#availability-filter").value = "";
    renderBooks();
    $("#catalogue").scrollIntoView({ behavior: "smooth" });
  });
  $("#book-grid").addEventListener("click", async event => {
    const button = event.target.closest("[data-favorite]");
    if (!button) return;
    const bookId = button.dataset.favorite;
    if (!state.user) {
      state.pendingFavoriteBookId = bookId;
      openLogin("user");
      return;
    }
    button.disabled = true;
    try {
      const result = await api("/api/favorite", {
        method: "PUT",
        body: JSON.stringify({ bookId: state.favoriteBookId === bookId ? null : bookId })
      });
      state.favoriteBookId = result.bookId;
      renderBooks();
      toast(result.bookId ? "Votre coup de cœur a été mis à jour." : "Livre retiré de vos coups de cœur.");
    } catch (error) {
      button.disabled = false;
      toast(error.message, true);
    }
  });
  $$(".nav-link").forEach(link => link.addEventListener("click", () => {
    $$(".nav-link").forEach(item => item.classList.toggle("active", item === link));
    $(".main-nav").classList.remove("open");
    $(".menu-toggle").setAttribute("aria-expanded", "false");
  }));
  $(".menu-toggle").addEventListener("click", () => {
    const open = $(".main-nav").classList.toggle("open");
    $(".menu-toggle").setAttribute("aria-expanded", String(open));
  });
  $$(".login-trigger").forEach(button => button.addEventListener("click", () => openLogin(button.dataset.role || "admin")));
  $(".admin-trigger").addEventListener("click", () => $("#administration").scrollIntoView({ behavior: "smooth" }));
  $$("[data-close-dialog]").forEach(button => button.addEventListener("click", () => button.closest("dialog").close()));
  $$("#login-dialog, #record-dialog").forEach(dialog => dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  }));
  $("#login-dialog").addEventListener("close", () => {
    state.pendingFavoriteBookId = null;
  });
  $("#login-form").addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    $("#login-error").textContent = "";
    try {
      const form = new FormData(event.currentTarget);
      const result = await api("/api/login", { method: "POST", body: JSON.stringify({ username: form.get("username"), password: form.get("password"), role: state.loginRole }) });
      setAuthenticatedUser(result.user);
      await refreshCollections();
      state.favoriteBookId = (await api("/api/favorite")).bookId;
      if (state.pendingFavoriteBookId) {
        const pendingBookId = state.pendingFavoriteBookId;
        state.pendingFavoriteBookId = null;
        try {
          const favorite = await api("/api/favorite", {
            method: "PUT",
            body: JSON.stringify({ bookId: pendingBookId })
          });
          state.favoriteBookId = favorite.bookId;
        } catch (error) {
          toast(error.message, true);
        }
      }
      renderBooks();
      $("#login-dialog").close();
      event.currentTarget.reset();
      if (result.user.role === "admin") {
        toast("Bienvenue dans votre espace d'administration.");
        $("#administration").scrollIntoView({ behavior: "smooth" });
      } else {
        toast("Bienvenue dans votre espace lecteur. La consultation est ouverte.");
        $("#catalogue").scrollIntoView({ behavior: "smooth" });
      }
    } catch (error) {
      $("#login-error").textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  $$("#logout-button, .reader-logout").forEach(button => button.addEventListener("click", async () => {
    try {
      await api("/api/logout", { method: "POST", body: "{}" });
      state.users = [];
      state.pendingFavoriteBookId = null;
      setAuthenticatedUser(null);
      renderBooks();
      toast("Vous êtes déconnecté·e.");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      toast(error.message, true);
    }
  }));
  $$(".admin-tab").forEach(button => button.addEventListener("click", () => {
    state.activeCollection = button.dataset.collection;
    $$(".admin-tab").forEach(tab => {
      const active = tab === button;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    $("#admin-search").value = "";
    renderAdminTable();
  }));
  $("#admin-search").addEventListener("input", renderAdminTable);
  $("#add-record").addEventListener("click", () => openRecordDialog());
  $("#admin-tbody").addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const row = button.closest("tr");
    const record = state[state.activeCollection].find(item => item.id === row.dataset.id);
    if (!record) return;
    if (button.dataset.action === "edit") {
      openRecordDialog(record);
      return;
    }
    if (!window.confirm(`Supprimer ${labels[state.activeCollection]} « ${record.title || record.name || record.username} » ? Cette action est définitive.`)) return;
    try {
      await api(`/api/${state.activeCollection}/${encodeURIComponent(record.id)}`, { method: "DELETE" });
      await refreshCollections();
      toast(`${labels[state.activeCollection][0].toUpperCase()}${labels[state.activeCollection].slice(1)} supprimé·e.`);
    } catch (error) {
      toast(error.message, true);
    }
  });
  $("#record-form").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const submit = formElement.querySelector('[type="submit"]');
    submit.disabled = true;
    $("#record-error").textContent = "";
    const form = new FormData(formElement);
    const body = Object.fromEntries(form.entries());
    const availability = formElement.elements.namedItem("available");
    if (availability) body.available = availability.checked;
    if (state.activeCollection === "genres") body.color = formElement.elements.namedItem("color").value;
    const method = state.editingId ? "PUT" : "POST";
    const endpoint = `/api/${state.activeCollection}${state.editingId ? `/${encodeURIComponent(state.editingId)}` : ""}`;
    try {
      await api(endpoint, { method, body: JSON.stringify(body) });
      await refreshCollections();
      $("#record-dialog").close();
      toast(`${labels[state.activeCollection][0].toUpperCase()}${labels[state.activeCollection].slice(1)} ${state.editingId ? "mis·e à jour" : "ajouté·e"}.`);
    } catch (error) {
      $("#record-error").textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
}

async function start() {
  setupEvents();
  try {
    const [books, authors, genres, session] = await Promise.all([
      api("/api/books"), api("/api/authors"), api("/api/genres"), api("/api/session")
    ]);
    state.books = books;
    state.authors = authors;
    state.genres = genres;
    setAuthenticatedUser(session.user);
    if (session.user) state.favoriteBookId = (await api("/api/favorite")).bookId;
    if (state.user?.role === "admin") state.users = await api("/api/users");
    renderAll();
  } catch (error) {
    $("#results-count").textContent = "La bibliothèque n'a pas pu être chargée.";
    toast(error.message, true);
  }
}

start();
