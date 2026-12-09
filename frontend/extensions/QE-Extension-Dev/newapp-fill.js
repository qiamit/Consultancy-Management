/**
 * QE Consultancy — Manak "Apply for new licence" fill (New Application section), domestic /MANAK/ and FMCS /FMCS/.
 *
 * Armed by Manak Assist in Consultancy Pro (background: qeManakNewApp → after captcha sign-in
 * qeManakNewAppEnabled). Payload: chrome.storage.local.newAppFill (kind QE_MANAK_NEWAPP_V1,
 * built by frontend/web/src/features/bis/projects/manakNewAppPayload.ts).
 *
 * On each licence step page it fills what it can find, uploads stored files, adds table rows,
 * and shows a panel listing what it filled and what it could not find. It never clicks
 * Next / Submit / Proceed to Payment / Pay — the user reviews and moves on.
 */
(function () {
  if (window.__qeNewAppLoaded) return;
  window.__qeNewAppLoaded = true;

  const NEVER_CLICK = /proceed\s*to\s*pay|pay\s*(fee|now)?$|make\s*payment|final\s*submit|^submit$|next|save\s*&\s*next|delete|remove/i;
  const ADD_LABEL = /^\s*(\+\s*)?add(\s*(more|details|row|new))?\s*\+?\s*$/i;

  /** Foreign manufacturer (FMCS) portal: same 9 steps under /FMCS/, Option 1 only, a few fields of its own. */
  const FMCS = /\/FMCS\//i.test(location.pathname);

  const norm = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  const low = (v) => norm(v).toLowerCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ───────── steps ───────── */

  // Markers: field names seen on the portal (docs/manak-new-application-audit.md) + visible headings.
  const STEPS = [
    { id: "preview", title: "Preview", text: /proceed\s*to\s*payment/i },
    { id: "general", title: "1 · General Information", names: [/^sitBISSelect$/, /^productVarities0$/, /^standardNumberTemp$/], text: /scheme\s*of\s*inspection/i },
    { id: "management", title: "2 · Management", names: [/^topManagementPersonName0$/], text: /top\s*management/i },
    // Test Reports and Declaration also mention raw material / packaging, so they are checked first.
    { id: "test-reports", title: "6 · Test Reports", names: [/^testDelayReason$/, /^longDurationTestsFlag$/], text: /test\s*report\s*(is\s*)?complete/i },
    { id: "declaration", title: "7 · Declaration", names: [/^appSubmittingPersonName$/, /^isWeeklyOff$/], text: /person\s*submitting/i },
    { id: "manufacturing", title: "3 · Manufacturing", names: [/^rawMaterial0$/, /^docId909$/, /^isOutsource$/], text: /raw\s*material/i },
    { id: "packaging", title: "4 · Packaging / Brand", names: [/^markingMethod$/, /^packagingNature$/], text: /method\s*of\s*marking/i },
    { id: "testing", title: "5 · Testing", names: [/^isInhouseTesting$/], text: /in[\s-]*house\s*testing/i },
  ];

  // FMCS step pages are named; the name is the surest marker (field names repeat across steps).
  const FMCS_PAGES = [
    [/FMCS_GeneralInfomationForm/i, "general"],
    [/FMCS_ManagementDetails/i, "management"],
    [/FMCS_ManufacturingProcess|addRawMatrialDetails/i, "manufacturing"],
    [/FMCS_PackagingDetails/i, "packaging"],
    [/FMCS_TestingInspection/i, "testing"],
    [/FMCS_TestReport/i, "test-reports"],
    [/FMCS_Declaration/i, "declaration"],
  ];

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  function fields(root) {
    return Array.from((root || document).querySelectorAll("input, select, textarea")).filter(
      (el) => el.type !== "hidden" && !el.disabled && !el.readOnly,
    );
  }

  function detectStep() {
    const all = Array.from(document.querySelectorAll("input, select, textarea, button, a"));
    const nameBlob = all.map((el) => `${el.name || ""} ${el.id || ""}`).join(" ");
    const hasName = (re) => all.some((el) => re.test(el.name || "") || re.test(el.id || ""));
    const pageText = document.body ? document.body.innerText || "" : "";
    if (STEPS[0].text.test(pageText) && !fields().some((el) => el.type !== "checkbox" && visible(el))) return STEPS[0];
    if (FMCS) {
      // FMCS Preview (step 8) repeats every step's fields read-only — never fill it.
      if (/FMCS_PreviewPage|FMCS_Payment/i.test(location.pathname)) return STEPS[0];
      const hit = FMCS_PAGES.find(([re]) => re.test(location.pathname));
      const step = hit && STEPS.find((s) => s.id === hit[1]);
      if (step && fields().length > 0) return { ...step, title: `FMCS ${step.title}` };
    }
    for (const step of STEPS.slice(1)) {
      if ((step.names || []).some((re) => hasName(re))) return step;
    }
    for (const step of STEPS.slice(1)) {
      if (step.text && step.text.test(pageText) && fields().length > 0) return step;
    }
    return null;
  }

  /* ───────── finding fields ───────── */

  function labelTextFor(el) {
    const parts = [];
    if (el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) parts.push(lab.innerText);
    }
    const wrap = el.closest("label");
    if (wrap) parts.push(wrap.innerText);
    if (el.getAttribute("aria-label")) parts.push(el.getAttribute("aria-label"));
    if (el.placeholder) parts.push(el.placeholder);
    // Table layouts: header cell of the same column, or the cell to the left.
    const td = el.closest("td, th");
    if (td) {
      const tr = td.parentElement;
      const prev = td.previousElementSibling;
      if (prev && !prev.querySelector("input, select, textarea")) parts.push(prev.innerText);
      const table = td.closest("table");
      if (table && tr) {
        const idx = Array.from(tr.children).indexOf(td);
        const head = table.querySelector("thead tr") || table.querySelector("tr");
        if (head && head !== tr && head.children[idx]) parts.push(head.children[idx].innerText);
      }
    }
    // Bootstrap form-group layouts: the nearest preceding label in the same group.
    const group = el.closest(".form-group, .col-md-3, .col-md-4, .col-md-6, .col-sm-6, .col-lg-4, .col-lg-3");
    if (group) {
      const lab = group.querySelector("label");
      if (lab) parts.push(lab.innerText);
    }
    return low(parts.join(" | "));
  }

  function nameBlobOf(el) {
    return `${el.name || ""} ${el.id || ""}`;
  }

  /** Section root: the smallest container under a heading that holds form fields. */
  function sectionRoot(headingRe) {
    if (!headingRe) return document;
    const heads = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, h5, h6, legend, .card-header, .panel-heading, .box-title, th, b, strong, span, div, p, label"),
    ).filter((el) => {
      const t = norm(el.innerText);
      return t.length > 0 && t.length < 90 && headingRe.test(t) && visible(el);
    });
    for (const h of heads) {
      let node = h;
      for (let i = 0; i < 7 && node; i += 1) {
        node = node.parentElement;
        if (node && fields(node).length > 0) return node;
      }
    }
    return null;
  }

  function findField(spec, root) {
    const scope = root || document;
    const list = fields(scope).filter((el) => (spec.type === "file" ? el.type === "file" : el.type !== "file"));
    for (const re of spec.names || []) {
      // Exact patterns (^…$) must match the name or the id on its own, not "name id" together.
      const hit = list.find((el) => !el.__qeUsed && (re.test(el.name || "") || re.test(el.id || "") || re.test(nameBlobOf(el))));
      if (hit) return hit;
    }
    for (const re of spec.labels || []) {
      const hit = list.find((el) => re.test(labelTextFor(el)) && !el.__qeUsed);
      if (hit) return hit;
    }
    return null;
  }

  /* ───────── setting values ───────── */

  function nudgePage(el) {
    el.setAttribute("data-qe-newapp-changed", "1");
    document.dispatchEvent(new CustomEvent("qe-newapp-jq-change"));
  }

  function setText(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function toPortalDate(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value || "");
  }

  function pickOption(select, value) {
    const want = low(value);
    if (!want) return null;
    const opts = Array.from(select.options).filter((o) => o.value !== "" && !/^-*\s*select/i.test(o.text));
    // Units: Manak writes "1 K.G", "1 Mtr" … (the unit per 1), the app writes "Kg", "Mtr". Compare letters and digits only.
    const unitKey = (t) => low(t).replace(/^1\s+(?=\D)/, "").replace(/[^a-z0-9]/g, "");
    const wantUnit = unitKey(value);
    return (
      opts.find((o) => low(o.text) === want || low(o.value) === want) ||
      (wantUnit ? opts.find((o) => unitKey(o.text) === wantUnit) : null) ||
      opts.find((o) => low(o.text).startsWith(want)) ||
      opts.find((o) => low(o.text).includes(want)) ||
      opts.find((o) => want.includes(low(o.text)) && low(o.text).length > 2) ||
      null
    );
  }


  /**
   * Best Manak variety option for a sample's own variety text, when the texts differ (Manak lists the Step 1 names, e.g.
   * "Class 2 (0.25 MPa) for Size 12 mm / 16 mm / 20 mm"; the sample says "Class 2, 0.25 MPa, 16 mm").
   * Words and numbers are compared (numbers as numbers, so 0.2 = 0.20); the option that holds most of the sample's words
   * wins, and only when it clearly beats the rest. Returns null when nothing is clear (the user then picks it).
   */
  function pickVarietyFuzzy(select, value) {
    const STOP = new Set(["for", "size", "sizes", "of", "the", "and", "with", "mm", "mpa", "kg", "cm", "type", "to", "in", "a", "an", "is", "as"]);
    const tokens = (text) =>
      String(text || "")
        .toLowerCase()
        .match(/\d+(?:\.\d+)?|[a-z]+/g)
        ?.map((t) => (/^\d/.test(t) ? String(parseFloat(t)) : t))
        .filter((t) => !STOP.has(t)) || [];
    const want = Array.from(new Set(tokens(value)));
    if (!want.length) return null;
    const opts = Array.from(select.options).filter((o) => o.value !== "" && !/^-*\s*select/i.test(o.text));
    const scored = opts
      .map((o) => {
        const have = new Set(tokens(o.text));
        const hit = want.filter((t) => have.has(t)).length;
        // A different class number or pressure is a miss even when the sizes agree.
        const clash = want.some((t, i) => /^\d/.test(t) && want[i - 1] === "class" && !have.has(t));
        return { o, score: clash ? 0 : hit / want.length, hit };
      })
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best || best.score < 0.5 || best.hit < 1) return null;
    if (scored[1] && scored[1].score === best.score) return null;
    return best.o;
  }

  /** Returns "filled" | "same" | "no-option". */
  /** Packaging step (domestic and FMCS): lengths Manak's nextfunction() refuses ("Length of … is greater then N"). */
  const PORTAL_TEXT_LIMITS = { packagingNature: 100, packageQuantity: 50, markingArticle: 100, markingMethodOther: 100, batchCode: 50 };

  function setValue(el, raw) {
    let value = el.type === "date" ? String(raw) : /date/i.test(nameBlobOf(el)) ? toPortalDate(raw) : String(raw);
    if (el.tagName === "SELECT") {
      if (el.multiple) {
        const wants = String(raw).split(/\s*[,;/+]\s*/).filter(Boolean);
        const picks = wants.map((w) => pickOption(el, w)).filter(Boolean);
        if (!picks.length) return "no-option";
        const before = Array.from(el.selectedOptions).map((o) => o.value).join("#");
        Array.from(el.options).forEach((o) => {
          o.selected = picks.includes(o);
        });
        if (Array.from(el.selectedOptions).map((o) => o.value).join("#") === before) return "same";
      } else {
        const o = pickOption(el, value);
        if (!o) return "no-option";
        if (el.value === o.value) return "same";
        el.value = o.value;
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      nudgePage(el);
      return "filled";
    }
    if (el.type === "radio") {
      const group = el.name ? document.querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`) : [el];
      const want = low(value);
      const hit = Array.from(group).find((r) => low(r.value) === want || labelTextFor(r).includes(want));
      if (!hit) return "no-option";
      if (hit.checked) return "same";
      hit.click();
      return "filled";
    }
    if (el.type === "checkbox") {
      const on = /^(yes|true|1|on|i agree)$/i.test(value);
      if (el.checked === on) return "same";
      el.click();
      return "filled";
    }
    // Contact No. boxes take digits only, 10 at most: "+39 030 2150111" → "0302150111", "+91 98765 43210" →
    // "9876543210" (country code dropped). Foreign (FMCS) numbers would otherwise stop the step.
    if (/ContactNumber|MobileNo|PhoneNo/i.test(el.id || el.name || "") && el.maxLength > 0) {
      const digits = String(value).replace(/\D/g, "");
      if (digits) value = digits.length > el.maxLength ? digits.slice(-el.maxLength) : digits;
    }
    if (norm(el.value) === norm(value)) return "same";
    // Setting .value bypasses maxlength; Manak would cut or reject it — let the user shorten it instead.
    if (el.maxLength > 0 && String(value).length > el.maxLength) return `too-long:${el.maxLength}`;
    // Limits Manak checks only in its Next script (no maxlength on the box).
    const jsLimit = PORTAL_TEXT_LIMITS[el.id];
    if (jsLimit && String(value).length > jsLimit) return `too-long:${jsLimit}`;
    setText(el, value);
    nudgePage(el);
    return "filled";
  }

  /* ───────── files ───────── */

  function fetchFile(file) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "QE_NEWAPP_FETCH_FILE", url: file.url }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok) {
            resolve({ error: (res && res.error) || "Download failed" });
            return;
          }
          const bin = atob(res.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          resolve({ bytes, mime: file.mime || res.mime || "" });
        });
      } catch (error) {
        resolve({ error: String(error && error.message ? error.message : error) });
      }
    });
  }

  /*
   * Manak checks the file-name extension of each upload: the Technical Staff qualification document must be a PDF and
   * the photo a JPG / JPEG ("Please upload file with extension pdf only"). The stored file may be a picture of the
   * certificate, a PNG photo, or carry a name whose extension does not match its content — so the type is read from
   * the bytes, the file is converted when Manak wants another type, and the name always ends in the real extension.
   */
  const SLOT_WANTS = { "staff-education": "pdf", "staff-photo": "jpg", "air-nomination": "pdf", "form-iv": "pdf", "rm-test-report": "pdf", consent: "pdf" };
  const EXT_RE = /\.(pdf|jpe?g|png|gif|webp|bmp|tiff?|heic|docx?|xlsx?)$/i;

  function sniffType(bytes) {
    const b = bytes;
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "pdf";
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif";
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "webp";
    if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
    return "";
  }

  /** What the Manak input accepts, from its slot or its accept attribute: "pdf", "jpg" or "" (anything). */
  function wantedType(input, file) {
    if (SLOT_WANTS[file.slot]) return SLOT_WANTS[file.slot];
    const acc = String(input.getAttribute("accept") || "").toLowerCase();
    if (!acc) return "";
    const pdf = /pdf/.test(acc);
    const jpg = /jpe?g|image\/\*/.test(acc);
    if (pdf && !jpg) return "pdf";
    if (jpg && !pdf) return "jpg";
    return "";
  }

  /** Any picture the browser can read → JPEG (white behind transparency), with its size. */
  async function toJpeg(bytes, mime) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mime || "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Picture could not be converted");
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  }

  /** A one-page PDF (A4 width) showing the JPEG. */
  function jpegToPdf(jpeg, width, height) {
    const enc = new TextEncoder();
    const W = 595;
    const H = Math.max(1, Math.round((W * height) / width));
    const draw = enc.encode(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`);
    const parts = [];
    const offsets = [];
    let length = 0;
    const push = (chunk) => {
      const c = typeof chunk === "string" ? enc.encode(chunk) : chunk;
      parts.push(c);
      length += c.length;
    };
    const obj = (n, body) => {
      offsets[n] = length;
      push(`${n} 0 obj\n${body}\nendobj\n`);
    };
    push("%PDF-1.4\n");
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
    offsets[4] = length;
    push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push("\nendstream\nendobj\n");
    offsets[5] = length;
    push(`5 0 obj\n<< /Length ${draw.length} >>\nstream\n`);
    push(draw);
    push("\nendstream\nendobj\n");
    const xref = length;
    push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, "0")} 00000 n \n`).join("")}`);
    push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(length);
    let at = 0;
    parts.forEach((c) => {
      out.set(c, at);
      at += c.length;
    });
    return out;
  }

  const MIME = { pdf: "application/pdf", jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };

  /** The file as Manak wants it: right type (converted when needed) and a name ending in the real extension. */
  async function readyFile(input, file, got) {
    const want = wantedType(input, file);
    let bytes = got.bytes;
    let type = sniffType(bytes) || (EXT_RE.exec(file.fileName || "") || [])[1] || "";
    type = type.toLowerCase().replace("jpeg", "jpg");
    let note = "";
    const isPicture = ["jpg", "png", "gif", "webp", "bmp"].includes(type);
    if (want === "jpg" && type !== "jpg" && isPicture) {
      bytes = (await toJpeg(bytes, MIME[type])).bytes;
      note = `converted ${type.toUpperCase()} to JPG`;
      type = "jpg";
    } else if (want === "pdf" && type !== "pdf" && isPicture) {
      const jpeg = await toJpeg(bytes, MIME[type]);
      bytes = jpegToPdf(jpeg.bytes, jpeg.width, jpeg.height);
      note = `converted ${type.toUpperCase()} picture to PDF`;
      type = "pdf";
    } else if (want && type && want !== type) {
      return { error: `Manak needs a ${want.toUpperCase()} file; this one is ${type.toUpperCase()} — attach a ${want.toUpperCase()} in Consultancy Pro` };
    }
    const base = (file.fileName || "document").replace(EXT_RE, "").replace(/[\\/:*?"<>|]+/g, " ").trim() || "document";
    const name = type ? `${base}.${type === "jpg" ? "jpg" : type}` : file.fileName || "document";
    return { file: new File([bytes], name, { type: MIME[type] || got.mime || "" }), note };
  }

  async function setFile(input, file) {
    if (input.files && input.files.length > 0) return "same";
    const got = await fetchFile(file);
    if (!got.bytes) return `error: ${got.error}`;
    let ready;
    try {
      ready = await readyFile(input, file, got);
    } catch (error) {
      return `error: ${String(error && error.message ? error.message : error)}`;
    }
    if (!ready.file) return `error: ${ready.error}`;
    const dt = new DataTransfer();
    dt.items.add(ready.file);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    nudgePage(input);
    if (ready.note) file.__qeNote = ready.note;
    return "filled";
  }

  /* ───────── rows ───────── */

  function pageHasValue(text) {
    const t = low(text);
    if (!t || t.length < 3) return false;
    // Text already listed in a table (saved rows), not just typed into an input.
    return Array.from(document.querySelectorAll("table td")).some(
      (td) => !td.querySelector("input, select, textarea") && low(td.innerText) === t,
    );
  }

  function findAddButton(root, nameRe) {
    const scope = root || document;
    const btns = Array.from(scope.querySelectorAll("button, input[type=button], a.btn, a[onclick], span.btn"))
      .filter(visible)
      .filter((b) => !NEVER_CLICK.test(norm(b.innerText || b.value)));
    if (nameRe) {
      const byName = btns.find((b) => nameRe.test(`${b.id || ""} ${b.name || ""} ${b.getAttribute("onclick") || ""}`));
      if (byName) return byName;
    }
    return btns.find((b) => ADD_LABEL.test(norm(b.innerText || b.value))) || null;
  }

  /* ───────── step plans ───────── */

  const FILE_SLOTS = {
    "own-sit": { names: [/sitApplicantFileUpload/i], labels: [/own\s*sit|scheme\s*of\s*inspection/i] },
    statutory: { names: [/^statutoryPermissionsFile$/], labels: [] },
    "auth-letter": { names: [/^authLetterFlagFile$/], labels: [] },
    "outsource-controls": { names: [/^docId930$/], labels: [/controls\s*being\s*exercised/i] },
    hygiene: { names: [/^docId316$/], labels: [/hygien/i] },
    "process-flow": { names: [/^docId909$/], labels: [/process\s*flow/i] },
    "plant-layout": { names: [/^docId203$/], labels: [/layout/i] },
    machinery: { names: [/^docId908$/], labels: [/machinery/i] },
    equipment: { names: [/^docId305$/], labels: [/testing\s*equipment|equipment\s*list/i] },
    label: { names: [/^formLabelFile$/], labels: [/form\s*of\s*label/i] },
    brand: { names: [/brandFile/i], labels: [/brand/i] },
    variety: { names: [/productVarit.*file|productVaritiesFile/i], labels: [/supporting\s*doc/i] },
    "staff-education": { names: [/qualification.*(file|doc)|education/i], labels: [/qualification\s*(doc|certificate|file)|education/i] },
    "staff-photo": { names: [/photo/i], labels: [/photo/i] },
    consent: { names: [/^docId306$/, /consent/i], labels: [/consent/i] },
    // FMCS
    "air-nomination": { names: [/^allIndiaRepresentativeDetailsNominationLetterDocumentFile0$/], labels: [/nomination/i] },
    "form-iv": { names: [/^docId913$/], labels: [/in\s*house\s*test\s*report/i] },
  };

  function scalar(key, value, names, labels, extra) {
    return { kind: "field", key, value, names, labels, ...(extra || {}) };
  }

  function planFor(stepId, d) {
    const g = d.general || {};
    const m = d.management || {};
    const mf = d.manufacturing || {};
    const pk = d.packaging || {};
    const t = d.testing || {};
    const dc = d.declaration || {};
    const plan = [];
    const files = (slot) => (d.files || []).filter((f) => f.slot === slot);
    // FMCS data from the app; a payload without scheme (older app) on an /FMCS/ page is still treated as FMCS.
    const fm = FMCS || d.scheme === "fmcs";

    if (stepId === "general" && fm) {
      // FMCS: the BIS SIT is a radio list (sitselect#) — choosing it accepts the SIT; there is no own-SIT upload.
      plan.push({ kind: "fmcs-sit", key: "SIT document" });
    }
    if (stepId === "general" && !fm) {
      plan.push(scalar("SIT accepted", g.sitAccept, [/sitBISSelect/i], [/scheme\s*of\s*inspection|sit/i]));
      // "No" (Own SIT) reveals sitApplicantFileUpload — the app sends its generated CMPF-311 PDF.
      if (g.sitAccept === "No") {
        files("own-sit").forEach((f) => plan.push({ kind: "file", key: "Own SIT document", slot: "own-sit", file: f }));
      }
      // "Yes" reveals selectSIT, the BIS SIT document list (e.g. "PM/ 14650/3Nov2023"): pick it.
      if (g.sitAccept === "Yes") plan.push({ kind: "sit-doc", key: "SIT document" });
    }
    if (stepId === "general") {
      // Manak renders variety row 0 (productVarities0 / productVaritiesFile0); "+" (addproductVarities())
      // appends the next blank row, so add first, then fill row i.
      (g.varieties || []).forEach((v, i) =>
        plan.push({
          kind: "indexed",
          key: `Variety ${i + 1}`,
          index: i,
          add: /addproductVarities/i,
          cells: [{ key: "Variety", value: v.name, idPrefix: "productVarities" }],
          files: files("variety")
            .filter((f) => f.row === i)
            .map((f) => ({ ...f, idPrefix: "productVaritiesFile" })),
        }),
      );
    }

    if (stepId === "management") {
      // ManagementDetails: numbered rows (…0, …1); "+" = addtopManagement() / addtechnicalManagement().
      (m.topManagement || []).forEach((r, i) =>
        plan.push({
          kind: "indexed",
          key: `Top management ${i + 1}`,
          index: i,
          add: /addtopManagement/i,
          cells: [
            { key: "Name", value: r.name, idPrefix: "topManagementPersonName" },
            { key: "Designation", value: r.designation, idPrefix: "topManagementPersonDesignation" },
            { key: "Contact", value: r.mobile, idPrefix: "topManagementPersonContactNumber" },
            { key: "Email", value: r.email, idPrefix: "topManagementPersonEmailId" },
            { key: "DIN", value: r.din, idPrefix: "topManagementPersonDIN" },
          ],
        }),
      );
      if (fm) {
        const a = m.air;
        if (!a) plan.push({ kind: "note-empty", key: "AIR details (Step 2 AIR panel)" });
        else {
          // AIR Details (Single): one fixed row …0, no "+"; then the nomination form PDF and the residency tick.
          plan.push({
            kind: "indexed",
            key: "AIR",
            index: 0,
            add: /qe-no-add-button/,
            cells: [
              { key: "Name", value: a.name, idPrefix: "allIndiaRepresentativeDetailsPersonName" },
              { key: "Designation", value: a.designation, idPrefix: "allIndiaRepresentativeDetailsPersonDesignation" },
              { key: "Contact", value: a.mobile, idPrefix: "allIndiaRepresentativeDetailsPersonContactNumber" },
              { key: "Email", value: a.email, idPrefix: "allIndiaRepresentativeDetailsPersonEmailId" },
              { key: "DIN", value: a.din, idPrefix: "allIndiaRepresentativeDetailsPersonDIN", optional: true },
            ],
            files: files("air-nomination").map((f) => ({ ...f, idPrefix: "allIndiaRepresentativeDetailsNominationLetterDocumentFile" })),
          });
          plan.push({ kind: "fmcs-air-residency", key: "AIR residency status", value: a.residency });
        }
      }
      const c = m.correspondence || {};
      plan.push(scalar("Correspondence address", c.addressType, [/^correspondenceCommunication$/], []));
      plan.push(scalar("Correspondence contact person", c.name, [/^correspondencePersonName$/], []));
      plan.push(scalar("Correspondence designation", c.designation, [/^correspondencePersonDesignation$/], []));
      plan.push(scalar("Correspondence email", c.email, [/^correspondencePersonEmailId$/], []));
      plan.push(scalar("Correspondence contact number", c.mobile, [/^correspondencePersonContactNumber$/], []));
      (m.technicalStaff || []).forEach((r, i) =>
        plan.push({
          kind: "indexed",
          key: `Technical person ${i + 1}`,
          index: i,
          add: /addtechnicalManagement/i,
          cells: [
            { key: "Name", value: r.name, idPrefix: "technicalManagementPersonName" },
            { key: "Designation", value: r.designation, idPrefix: "technicalManagementPersonDesignation" },
            { key: "Qualification", value: r.qualification, idPrefix: "technicalManagementQualification" },
            { key: "Experience (years)", value: String(r.experienceYears || "").replace(/[^\d.]/g, ""), idPrefix: "technicalManagementExperiance" },
          ],
          files: [
            ...files("staff-education").filter((f) => f.row === i).map((f) => ({ ...f, idPrefix: "technicalManagementQualificationDocumentFile" })),
            ...files("staff-photo").filter((f) => f.row === i).map((f) => ({ ...f, idPrefix: "technicalManagementPersonPhoto" })),
          ],
        }),
      );
    }

    if (stepId === "manufacturing" && fm) {
      // FMCS: one input row (…0) saved by its own Save (addRawMatrialData(): two confirms, then the page reloads with the
      // row in the "Raw Material Details Saved" table). Raw materials go first, one per page load.
      plan.push({ kind: "fmcs-raw-materials", rows: mf.rawMaterials || [] });
      // "Units of Production (as per Marking Fee)": a number; "1 Unit =" is the IS unit (Manak lists one).
      plan.push(scalar("Units of production (per year)", mf.productionQuantity, [/^productionUnit$/], []));
    }
    if (stepId === "manufacturing" && !fm) {
      // ManufacturingProcess: numbered rows; "+" = addrawMaterial() (alerts "Enter Raw Material"
      // unless the last row is filled, so fill row i before adding row i+1).
      (mf.rawMaterials || []).forEach((r, i) =>
        plan.push({
          kind: "indexed",
          key: `Raw material ${i + 1}`,
          index: i,
          add: /addrawMaterial/i,
          cells: [
            { key: "Raw material / grade", value: r.rawMaterial, idPrefix: "rawMaterial" },
            { key: "Supplier", value: r.supplierName, idPrefix: "nameSupplier" },
            { key: "Conformity", value: r.conformity, idPrefix: "conformityMaterial" },
            { key: "Batches / nature of package", value: r.batches, idPrefix: "naturePackage" },
            { key: "Records maintained", value: r.recordsMaintained, idPrefix: "recordMaintained" },
          ],
        }),
      );
    }
    if (stepId === "manufacturing") {
      plan.push(scalar("Outsourcing", mf.outsourcing, [/^isOutsource$/], []));
      plan.push(scalar("Hygienic conditions", mf.hygiene, [/^isHyygenicCondition$/, /hygien/i], []));
      plan.push(scalar("Production unit", mf.productionUnit, [/^unit$/], [], { single: true }));
      plan.push(scalar("Production value", mf.productionValue, [/^productionValue$/], []));
      plan.push(scalar("Installed capacity", mf.installedCapacity, [/^presentCapacity$/], []));
      ["process-flow", "plant-layout", "machinery", "outsource-controls", "hygiene"].forEach((slot) =>
        files(slot).forEach((f) => plan.push({ kind: "file", key: f.label || slot, slot, file: f })),
      );
    }

    if (stepId === "packaging") {
      // PackagingDetails: fixed ids; brand rows numbered (brandName0 …), "+" = addBrandDetails().
      plan.push(scalar("Nature of packaging", pk.natureOfPackaging, [/^packagingNature$/], []));
      plan.push(scalar("Quantity per package", pk.quantityPerPackage, [/^packageQuantity$/], []));
      plan.push(scalar("Marking on article", pk.markingOnArticle, [/^markingArticle$/], []));
      plan.push(scalar("Method of marking", pk.methodOfMarking, [/^markingMethod$/], []));
      // "Any Other" reveals markingMethodOther (markingMethodChange()).
      if (pk.methodOfMarkingOther) plan.push(scalar("Other method of marking", pk.methodOfMarkingOther, [/^markingMethodOther$/], []));
      plan.push(scalar("Batch / code scheme", pk.batchNumbering, [/^batchCode$/], []));
      files("label").forEach((f) => plan.push({ kind: "file", key: "Form of label", slot: "label", file: f }));
      (pk.brands || []).forEach((b, i) =>
        plan.push({
          kind: "indexed",
          key: `Brand ${i + 1}`,
          index: i,
          add: /addBrandDetails/i,
          cells: [
            { key: "Brand name", value: b.brandName, idPrefix: "brandName" },
            { key: "Owned by", value: b.ownedBy, idPrefix: "brandOwned" },
            { key: "Registered", value: b.registeredStatus, idPrefix: "brandRegister" },
            { key: "Date of registration / introduction", value: b.registrationDate, idPrefix: "brandRegisterDate" },
          ],
          files: files("brand")
            .filter((f) => f.row === i)
            .map((f) => ({ ...f, idPrefix: "brandFile" })),
        }),
      );
      plan.push(scalar("I agree (undertaking)", "Yes", [/^agree$/], [], { type: "checkbox" }));
    }

    if (stepId === "testing") {
      // TestingInspection: isInhouseTesting (isInhouseTestingChange). docId305 equipment .xlsx always;
      // No → numbered sub-contract rows (clauseNumber#, testSubContract#, labSubContract# = BIS lab list,
      // consentLetterFile#), "+" = addTestingInspectionDetails().
      plan.push(scalar("In-house testing", t.inHouse, [/^isInhouseTesting$/], []));
      // docId305 (equipment .xlsx) is required in both cases ("Upload List of Testing Equipment").
      files("equipment").forEach((f) => plan.push({ kind: "file", key: "Testing equipment list", slot: "equipment", file: f }));
      if (fm && t.inHouse !== "Yes") {
        // FMCS: one consent letter (docId306) and rows with a lab type (labCombo) and, for a group / licensee lab, its name.
        files("consent").forEach((f) => plan.push({ kind: "file", key: "Consent letter", slot: "consent", file: f }));
        plan.push({ kind: "fmcs-lab-rows", rows: t.subcontracted || [] });
      }
      if (!fm && t.inHouse !== "Yes") {
        (t.subcontracted || []).forEach((r, i) =>
          plan.push({
            kind: "indexed",
            key: `Sub-contracted test ${i + 1}`,
            index: i,
            add: /addTestingInspectionDetails/i,
            cells: [
              { key: "IS clause", value: r.clauseNo, idPrefix: "clauseNumber" },
              { key: "Test", value: r.testName, idPrefix: "testSubContract" },
              { key: "BIS recognised lab", value: r.laboratoryName, optionValue: r.laboratoryCode, idPrefix: "labSubContract" },
            ],
            files: files("consent")
              .filter((f) => f.row === i)
              .map((f) => ({ ...f, idPrefix: "consentLetterFile" })),
          }),
        );
      }
    }

    if (stepId === "test-reports" && fm) {
      // FMCS Option 1: A) in-house test report (Form IV, docId913); B) raw material — does the IS require it, is it
      // established by the firm (Yes shows the rows), then rows of description, certificate, complete, conformity.
      const o1 = d.optionOne || { rawMaterialRequired: "No", rawMaterialEstablished: "No", rows: [] };
      files("form-iv").forEach((f) => plan.push({ kind: "file", key: "In-house test report (Form IV)", slot: "form-iv", file: f }));
      plan.push(scalar("IS requires raw material conformity", o1.rawMaterialRequired, [/^optionOneRawMaterial1Flag$/], []));
      if (o1.rawMaterialRequired === "Yes") {
        plan.push(scalar("Raw material conformity established by the firm", o1.rawMaterialEstablished, [/^optionOneRawMaterial2Flag$/], []));
      }
      if (o1.rawMaterialRequired === "Yes" && o1.rawMaterialEstablished === "Yes") {
        (o1.rows || []).forEach((r, i) =>
          plan.push({
            kind: "indexed",
            key: `Raw material report ${i + 1}`,
            index: i,
            add: /addrawMaterial/i,
            cells: [
              { key: "Raw material", value: r.description, idPrefix: "optionOneRawMaterial" },
              { key: "Report complete", value: r.complete, idPrefix: "optionOneTestReportComplete" },
              { key: "Conformity", value: r.conformity, idPrefix: "optionOneConformityRawMaterial" },
            ],
            files: files("rm-test-report")
              .filter((f) => f.row === i)
              .map((f) => ({ ...f, idPrefix: "optionOneTestReportFile" })),
          }),
        );
      }
    }
    if (stepId === "test-reports" && !fm) {
      // TestReport: one input row (productVarirtyDescription, qrCode by value, testReportComplete,
      // conformitySample) + #addDetails (addDetail()) appends it to the table. Lab report is pulled by QR.
      // The rows are laid out on the page (planReportRows), where Manak's variety list is known.
      plan.push({ kind: "report-rows", samples: d.testReports || [] });
      const o = d.testReportOptions || {};
      plan.push(scalar("Long duration tests", o.longDuration, [/^longDurationTestsFlag$/], []));
      plan.push(scalar("Raw material conformity", o.rawMaterialReports, [/^rawMaterialOption\dFlag$/], []));
    }

    if (stepId === "declaration") {
      plan.push(scalar("Name of person submitting", dc.name, [/^appSubmittingPersonName$/], []));
      plan.push(scalar("Designation of person submitting", dc.designation, [/^appSubmittingPersonDesignation$/], []));
      const days = dc.weeklyOffDays || [];
      plan.push(scalar("Weekly off", days.length ? "Yes" : "No", [/^isWeeklyOff$/], []));
      // isWeeklyOff = Yes reveals the weeklyOffDays multi-select (select2).
      if (days.length) plan.push(scalar("Weekly off days", days.join(", "), [/^weeklyOffDays$/], []));
      // Declaration answers from the app's Step 7; "Yes" reveals each upload field.
      plan.push(scalar("Statutory permissions", dc.statutoryPermissions || "No", [/^statutoryPermissionsFlag$/], []));
      files("statutory").forEach((f) => plan.push({ kind: "file", key: "Statutory permissions file", slot: "statutory", file: f }));
      plan.push(scalar("Other information", dc.otherInformation || "No", [/^otherInformationFlag$/], []));
      plan.push(scalar("Other request for consideration", dc.otherRequest || "No", [/^otherRequirementFlag$/], []));
      plan.push(scalar("Authorization letter", dc.authorizationLetter || "No", [/^authLetterFlag$/], []));
      files("auth-letter").forEach((f) => plan.push({ kind: "file", key: "Authorization letter", slot: "auth-letter", file: f }));
      // Other Information = every application document (PDF) + extra files; Other Request = its files.
      [["other-info", "otherInformationFile", "Other information"], ["other-request", "otherRequirementFile", "Other request"]].forEach(([slot, prefix, key]) => {
        const list = files(slot);
        if (list.length) plan.push({ kind: "file-rows", key, prefix, files: list });
      });
      // FMCS Declaration lists the undertakings as text only — no "I agree" box there.
      if (!fm) plan.push(scalar("I agree (undertaking)", "Yes", [/^agree$/], [], { type: "checkbox" }));
    }
    return plan;
  }

  /* ───────── running a step ───────── */

  async function runCells(cells, root, report, prefix) {
    for (const cell of cells) {
      if (!norm(cell.value)) {
        report.empty.push(`${prefix}${cell.key}`);
        continue;
      }
      const el = findField(cell, root);
      if (!el) {
        report.missing.push(`${prefix}${cell.key}`);
        continue;
      }
      el.__qeUsed = true;
      const res = setValue(el, cell.value);
      if (res === "filled") report.filled.push(`${prefix}${cell.key}`);
      else if (res === "no-option") {
        // Manak lists only the unit(s) that belong to this IS: a single real option is the one to take.
        const real = cell.single && el.tagName === "SELECT" ? Array.from(el.options).filter((o) => o.value && o.value !== "0" && !/^\s*-*\s*select/i.test(o.text)) : [];
        if (real.length === 1) {
          el.value = real[0].value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
          nudgePage(el);
          report.filled.push(`${prefix}${cell.key} (Manak's only option "${norm(real[0].text)}")`);
        } else report.missing.push(`${prefix}${cell.key} (no option "${cell.value}")`);
      }
      else if (String(res).startsWith("too-long")) report.missing.push(`${prefix}${cell.key} is ${String(cell.value).length} characters — Manak allows ${String(res).split(":")[1]}`);
      // A select change can reveal dependent fields — let the page react.
      if (el.tagName === "SELECT" && res === "filled") await sleep(400);
    }
  }

  async function runFiles(list, root, report, prefix) {
    for (const f of list || []) {
      const slot = FILE_SLOTS[f.slot] || {};
      const input = findField({ type: "file", names: slot.names, labels: slot.labels }, root || document);
      const name = `${prefix}${f.label || f.slot} file`;
      if (!input) {
        report.missing.push(name);
        continue;
      }
      input.__qeUsed = true;
      const res = await setFile(input, f);
      if (res === "filled") report.filled.push(f.__qeNote ? `${name} (${f.__qeNote})` : name);
      else if (res !== "same") report.missing.push(`${name} (${res})`);
    }
  }

  function alertCapture(on) {
    const root = document.documentElement;
    if (on) {
      root.removeAttribute("data-qe-newapp-alert-log");
      root.setAttribute("data-qe-newapp-alerts", "1");
    } else {
      root.removeAttribute("data-qe-newapp-alerts");
    }
    document.dispatchEvent(new CustomEvent("qe-newapp-alerts"));
  }

  async function runStep(step, data) {
    alertCapture(true);
    try {
      const report = await runStepInner(step, data);
      // Change handlers that validate uploads may alert a moment later.
      await sleep(1500);
      const log = document.documentElement.getAttribute("data-qe-newapp-alert-log") || "";
      report.portal = log ? log.split("\n").filter(Boolean) : [];
      return report;
    } finally {
      alertCapture(false);
    }
  }

  const selectByHandler = (re) =>
    Array.from(document.querySelectorAll("select")).find((el) => re.test(el.getAttribute("onchange") || ""));

  /**
   * New application (GeneralInfoForm without a draft): Do you know IS = Yes, type the IS digits,
   * Search (searchStandardNumber()), pick the IS (selectStandardNumberChange) and the procedure
   * option (standardOptionValueChange). A draft opened for edit already has these, so this is a no-op.
   */
  async function selectStandardAndOption(g, report) {
    const temp = document.getElementById("standardNumberTemp");
    if (!temp) return;
    const know = document.getElementById("knowStandardNumber");
    if (know) setValue(know, "Yes");
    let isSel = selectByHandler(/selectStandardNumberChange/);
    const chosen = (el) => el && el.selectedIndex > 0 && el.value && el.value !== "0";
    if (!chosen(isSel)) {
      if (!g.isDigits) {
        report.missing.push("Indian Standard (no IS number in Consultancy Pro)");
        return;
      }
      if (norm(temp.value) !== g.isDigits) setText(temp, g.isDigits);
      const search = Array.from(document.querySelectorAll("button, input[type=button]")).find((b) =>
        /searchStandardNumber/.test(b.getAttribute("onclick") || ""),
      );
      if (!search) {
        report.missing.push("Indian Standard: Search button");
        return;
      }
      search.click();
      for (let i = 0; i < 25; i += 1) {
        await sleep(400);
        isSel = selectByHandler(/selectStandardNumberChange/);
        if (isSel && isSel.options.length > 1) break;
      }
      if (!isSel || isSel.options.length < 2) {
        report.missing.push(`Indian Standard: IS ${g.isDigits} not found on Manak`);
        return;
      }
      const want = low(g.isLabel).replace(/\s+/g, "");
      const options = Array.from(isSel.options).slice(1);
      const opt = options.find((o) => low(o.text).replace(/\s+/g, "").startsWith(want)) || (options.length === 1 ? options[0] : null);
      if (!opt) {
        report.missing.push(`Indian Standard: choose ${g.isLabel} yourself`);
        return;
      }
      isSel.value = opt.value;
      isSel.dispatchEvent(new Event("change", { bubbles: true }));
      nudgePage(isSel);
      report.filled.push(`Indian Standard (${norm(opt.text).slice(0, 40)})`);
      await sleep(1500);
    }
    let optSel = selectByHandler(/standardOptionValueChange/);
    for (let i = 0; i < 10 && !(optSel && optSel.options.length > 1); i += 1) {
      await sleep(400);
      optSel = selectByHandler(/standardOptionValueChange/);
    }
    if (optSel && !chosen(optSel)) {
      if (setValue(optSel, g.procedureOption || "Option 2") === "no-option") report.missing.push(`Select Option: ${g.procedureOption}`);
      else report.filled.push(`Select Option (${g.procedureOption})`);
      await sleep(1500);
    }
  }

  const realOptions = (select) =>
    select && select.tagName === "SELECT"
      ? Array.from(select.options).filter((o) => o.value && o.value !== "0" && !/^\s*-*\s*select/i.test(o.text))
      : [];

  /** "Yes" to the BIS SIT reveals selectSIT (filled by Manak a moment later): choose the SIT document. */
  async function fillSitDocument(report) {
    const find = () => document.getElementById("selectSIT") || document.querySelector('select[name="selectSIT"]');
    let sel = find();
    for (let i = 0; i < 20 && !realOptions(sel).length; i += 1) {
      await sleep(400);
      sel = find();
    }
    const opts = realOptions(sel);
    if (!opts.length) {
      report.missing.push("SIT document (Manak shows no SIT document to choose — pick it yourself)");
      return;
    }
    if (sel.selectedIndex > 0 && opts.some((o) => o.value === sel.value)) {
      report.skipped.push(`SIT document (already ${norm(sel.selectedOptions[0].text)})`);
      return;
    }
    const pick = opts[0];
    sel.value = pick.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    nudgePage(sel);
    report.filled.push(`SIT document (${norm(pick.text)})${opts.length > 1 ? ` — Manak lists ${opts.length}, check it` : ""}`);
    await sleep(800);
  }

  /** A saved Step 6 table row (not the input row) that already has this variety and QR code. */
  function reportRowOnPage(variety, qr) {
    const q = low(qr);
    const v = low(variety);
    if (!q) return false;
    return Array.from(document.querySelectorAll("table tr")).some((tr) => {
      if (tr.querySelector("input, select, textarea")) return false;
      const cells = Array.from(tr.querySelectorAll("td")).map((td) => low(td.innerText));
      return cells.includes(q) && (!v || cells.includes(v));
    });
  }

  /**
   * Step 6 rows. Every variety from Step 1 (Manak's variety list) gets a row and every QR code is used at least once:
   * a sample goes on its own variety; a variety with no sample of its own takes the least-used QR code (samples with
   * no variety of their own first), so QR codes repeat when there are fewer QR codes than varieties. Samples left
   * over (more QR codes than varieties) still get a row on Manak's varieties in turn.
   */
  function planReportRows(samples, varietySelect) {
    const list = (samples || []).filter((s) => norm(s.qrCode));
    const opts = realOptions(varietySelect);
    const row = (s, variety, n) => ({
      key: `Test report ${n}`,
      index: n - 1,
      qr: s.qrCode,
      cells: [
        { key: "Variety", value: variety, id: "productVarirtyDescription" },
        { key: "QR code", value: s.qrCode, optionValue: s.qrCode, id: "qrCode", wait: 2500 },
        { key: "Test report complete", value: s.complete, id: "testReportComplete" },
        { key: "Conformity of sample", value: s.conformity, id: "conformitySample" },
      ],
    });
    if (!opts.length || !list.length) return { list: list.map((s, i) => row(s, s.variety, i + 1)) };
    const own = list.map((s) => {
      const v = norm(s.variety);
      if (!v) return null;
      if (opts.length === 1) return opts[0];
      return pickOption(varietySelect, v) || pickVarietyFuzzy(varietySelect, v);
    });
    const uses = own.map((o) => (o ? 1 : 0));
    const out = [];
    opts.forEach((opt) => {
      const mine = list.map((_, i) => i).filter((i) => own[i] === opt);
      if (mine.length) {
        mine.forEach((i) => out.push([i, opt]));
        return;
      }
      let best = 0;
      uses.forEach((u, i) => {
        if (u < uses[best]) best = i;
      });
      uses[best] += 1;
      out.push([best, opt]);
    });
    uses.forEach((u, i) => {
      if (!u) out.push([i, opts[out.length % opts.length]]);
    });
    const repeated = list.length < opts.length;
    return {
      list: out.map(([i, opt], n) => row(list[i], norm(opt.text), n + 1)),
      extra: repeated ? `Test reports: ${opts.length} varieties, ${list.length} QR code(s) — QR codes repeated so every variety has a row` : "",
    };
  }

  /** One Step 6 row: variety, QR code, report complete, conformity, then Add (addDetail()). */
  async function fillReportRow(item, report) {
    const prefix = `${item.key}: `;
    const variety = (item.cells.find((c) => c.id === "productVarirtyDescription") || {}).value;
    if (item.qr && reportRowOnPage(variety, item.qr)) {
      report.skipped.push(`${item.key} (${norm(variety) || "row"} with QR ${item.qr} already added)`);
      return;
    }
    let ok = true;
    // Every selected QR code gets a row. A QR with no variety of its own (a raw material sample, say) reuses
    // Manak's varieties in turn, so the same variety is repeated when there are fewer varieties than QR codes.
    const varietySelect = document.getElementById("productVarirtyDescription");
    const manakVarieties = varietySelect && varietySelect.tagName === "SELECT"
      ? Array.from(varietySelect.options).filter((o) => o.value && o.value !== "0" && !/^\s*-*\s*select/i.test(o.text))
      : [];
    const cycled = () => (manakVarieties.length ? manakVarieties[(item.index || 0) % manakVarieties.length] : null);
    const varietyCell = item.cells.find((c) => c.id === "productVarirtyDescription");
    if (varietyCell && !norm(varietyCell.value) && cycled()) {
      varietyCell.value = norm(cycled().text);
      report.filled.push(`${prefix}Variety repeated from Manak's list (no variety on this sample)`);
    }
    for (const cell of item.cells) {
      const el = document.getElementById(cell.id);
      if (!norm(cell.value)) {
        report.empty.push(`${prefix}${cell.key}`);
        ok = false;
        continue;
      }
      if (!el) {
        report.missing.push(`${prefix}${cell.key}`);
        ok = false;
        continue;
      }
      let res;
      const byValue = cell.optionValue && Array.from(el.options || []).find((o) => o.value === cell.optionValue || norm(o.text) === cell.optionValue);
      if (byValue) {
        el.value = byValue.value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        nudgePage(el);
        res = "filled";
      } else {
        res = setValue(el, cell.value);
        // The sample's variety text can differ from Manak's variety names: match by class, pressure and size.
        if (res === "no-option" && cell.id === "productVarirtyDescription" && el.tagName === "SELECT") {
          const fuzzy = pickVarietyFuzzy(el, cell.value);
          if (fuzzy) {
            el.value = fuzzy.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
            nudgePage(el);
            res = "filled";
            report.filled.push(`${prefix}Variety matched to "${norm(fuzzy.text)}"`);
          }
        }
        // Still no match: keep going with Manak's varieties in turn, so the QR code is not left out (the report says so).
        if (res === "no-option" && cell.id === "productVarirtyDescription" && cycled()) {
          const pick = cycled();
          el.value = pick.value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
          nudgePage(el);
          res = "filled";
          report.filled.push(`${prefix}Variety "${cell.value}" not in Manak's list — used "${norm(pick.text)}" (check it)`);
        }
        // One real option (e.g. the single variety from step 1) — that is the one.
        const real = el.tagName === "SELECT" ? Array.from(el.options).filter((o) => o.value && o.value !== "0" && !/^\s*-*\s*select/i.test(o.text)) : [];
        if (res === "no-option" && real.length === 1) {
          el.value = real[0].value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
          nudgePage(el);
          res = "filled";
        }
      }
      if (res === "no-option") {
        const listed = el.tagName === "SELECT" && cell.id === "productVarirtyDescription" ? ` — Manak has: ${Array.from(el.options).filter((o) => o.value).map((o) => norm(o.text)).join(" | ")}` : "";
        report.missing.push(`${prefix}${cell.key} (no option "${cell.value}"${listed})`);
        ok = false;
      } else report.filled.push(`${prefix}${cell.key}`);
      await sleep(cell.wait || 500);
    }
    const add = document.getElementById("addDetails");
    if (ok && add) {
      add.click();
      report.filled.push(`${prefix}Add clicked`);
      await sleep(2000);
    } else if (!ok) {
      report.missing.push(`${prefix}not added — complete the row in Consultancy Pro (conformity, QR)`);
    }
  }

  /* ───────── FMCS ───────── */

  const byId = (id) => document.getElementById(id);

  /** Sets one element found by id; reports like the table runner. Returns true when the value is in place. */
  async function setById(id, value, report, label, opts) {
    const el = byId(id);
    if (!norm(value)) {
      if (!(opts && opts.optional)) report.empty.push(label);
      return false;
    }
    if (!el) {
      report.missing.push(label);
      return false;
    }
    const byValue = opts && opts.optionValue && el.tagName === "SELECT" && Array.from(el.options).find((o) => o.value === opts.optionValue);
    let res;
    if (byValue) {
      res = el.value === byValue.value ? "same" : "filled";
      if (res === "filled") {
        el.value = byValue.value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        nudgePage(el);
      }
    } else {
      // Disabled by the page (e.g. textBox "NA" for a BIS lab) — not ours to change.
      if (el.disabled) return true;
      res = setValue(el, value);
    }
    if (res === "filled") report.filled.push(label);
    else if (res === "no-option") {
      report.missing.push(`${label} (no option "${value}")`);
      return false;
    } else if (String(res).startsWith("too-long")) {
      report.missing.push(`${label} is ${String(value).length} characters — Manak allows ${String(res).split(":")[1]}`);
      return false;
    }
    if (el.tagName === "SELECT" && res === "filled") await sleep(400);
    return true;
  }

  /** Step 1: tick the BIS SIT radio (sitselect#). More than one listed → the first, and the panel says so. */
  function fmcsSit(report) {
    const radios = Array.from(document.querySelectorAll("input[type=radio][name='sitselect']"));
    if (!radios.length) {
      report.missing.push("SIT document (Manak lists no Scheme of Inspection and Testing — pick it yourself)");
      return;
    }
    const on = radios.find((r) => r.checked);
    const text = (r) => norm((r.closest("tr") || r.parentElement || {}).innerText || r.value).slice(0, 60);
    if (on) {
      report.skipped.push(`SIT document (already ${text(on)})`);
      return;
    }
    radios[0].click();
    report.filled.push(`SIT document (${text(radios[0])})${radios.length > 1 ? ` — Manak lists ${radios.length}, check it` : ""}`);
  }

  /** Step 2: AIR residency — two tick boxes; tick the one that matches the app, untick the other. */
  function fmcsAirResidency(value, report) {
    const boxes = [byId("allIndiaRepresentativeDetailsResidentStatus1"), byId("allIndiaRepresentativeDetailsResidentStatus2")];
    if (!boxes[0] || !boxes[1]) {
      report.missing.push("AIR residency status");
      return;
    }
    const want = /working|organi[sz]ation|group/i.test(String(value || "")) ? 1 : 0;
    let changed = false;
    boxes.forEach((box, i) => {
      if (box.checked !== (i === want)) {
        box.click();
        changed = true;
      }
    });
    if (changed) report.filled.push(`AIR residency status (${want ? "working in applicant's organisation / group" : "Resident Indian"})`);
  }

  /**
   * Step 3 raw materials: Manak keeps one input row and saves it with its own Save (two confirms, then the page
   * reloads with the row listed under "Raw Material Details Saved"). Fill the first raw material not yet saved and save
   * it; the next page load does the next one. Returns true when a save was started (the page is about to reload).
   */
  async function fmcsRawMaterials(rows, report) {
    const savedText = Array.from(document.querySelectorAll("#tablogic tbody tr")).map((tr) => low(tr.innerText));
    const isSaved = (r) => savedText.some((t) => t.includes(low(r.rawMaterial)));
    const list = (rows || []).filter((r) => norm(r.rawMaterial));
    if (!list.length) {
      if (!savedText.length) report.empty.push("Raw materials (Step 3 Raw Material table)");
      return false;
    }
    list.filter(isSaved).forEach((r) => report.skipped.push(`Raw material ${r.rawMaterial} (saved)`));
    const pending = list.filter((r) => !isSaved(r));
    if (!pending.length) return false;
    const r = pending[0];
    const tryKey = `qeFmcsRawTry|${low(r.rawMaterial)}`;
    if (Number(sessionStorage.getItem(tryKey) || "0") >= 1) {
      report.missing.push(`Raw material "${r.rawMaterial}" — Manak did not list it after Save; check the row and click Save yourself`);
      return false;
    }
    const p = `Raw material ${list.indexOf(r) + 1}: `;
    const ok = [
      await setById("rawMaterial0", r.rawMaterial, report, `${p}Raw material / grade`),
      await setById("nameSupplier0", r.supplierName, report, `${p}Supplier`),
      await setById("supplierCountryId0", r.supplierCountry, report, `${p}Supplier country`),
      await setById("conformityMaterial0", r.conformity, report, `${p}Conformity`),
      await setById("naturePackage0", r.batches, report, `${p}Received mode / nature of package`),
      await setById("recordMaintained0", r.recordsMaintained || "Yes", report, `${p}Records maintained`),
    ].every(Boolean);
    const save = byId("save1");
    if (!ok || !save) {
      if (!save) report.missing.push(`${p}Save button`);
      report.missing.push(`${p}not saved — complete it in Consultancy Pro or on Manak`);
      return false;
    }
    sessionStorage.setItem(tryKey, "1");
    // addRawMatrialData() asks "You Are Going To Save!!" and "Are You Sure!!" — page-hook.js answers OK to both.
    document.documentElement.setAttribute("data-qe-newapp-confirms", "2");
    document.dispatchEvent(new CustomEvent("qe-newapp-confirm"));
    await sleep(200);
    save.click();
    report.filled.push(`${p}Save clicked (${pending.length - 1} more after this)`);
    report.reloading = true;
    return true;
  }

  /** Step 5 sub-contract rows: clause, test, lab type (labCombo), then the lab name (typed) or Manak's lab (OSL code). */
  async function fmcsLabRows(rows, report) {
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const p = `Sub-contracted test ${i + 1}: `;
      if (!byId(`clauseNumber${i}`)) {
        const add = Array.from(document.querySelectorAll("[onclick]")).find((e) => /addTestingInspectionDetails/.test(e.getAttribute("onclick") || ""));
        if (add) {
          add.click();
          await sleep(900);
        }
        if (!byId(`clauseNumber${i}`)) {
          report.missing.push(`${p}row (Manak did not add it — fill the row above completely)`);
          return;
        }
      }
      await setById(`clauseNumber${i}`, r.clauseNo, report, `${p}IS clause`);
      await setById(`testSubContract${i}`, r.testName, report, `${p}Test`);
      // Row 0's lab type and name boxes have no number (surveyItemTypeName, textBox); added rows do (…1, …2).
      const typeId = i === 0 && byId("surveyItemTypeName") ? "surveyItemTypeName" : `surveyItemTypeName${i}`;
      const textId = i === 0 && byId("textBox") ? "textBox" : `textBox${i}`;
      const type = r.labType || "BIS approved/empaneled lab";
      await setById(typeId, type, report, `${p}Type of lab`);
      if (/licensee|same group/i.test(type)) {
        await setById(textId, r.laboratoryName, report, `${p}Name of lab`);
      } else {
        await setById(`labSubContract${i}`, r.laboratoryName, report, `${p}BIS recognised lab`, { optionValue: r.laboratoryCode });
      }
    }
  }

  async function runStepInner(step, data) {
    document.querySelectorAll("input, select, textarea").forEach((el) => {
      el.__qeUsed = false;
    });
    const report = { filled: [], missing: [], empty: [], skipped: [] };
    if (step.id === "general") await selectStandardAndOption(data.general || {}, report);
    const plan = planFor(step.id, data);
    for (const item of plan) {
      if (item.kind === "field") {
        await runCells([item], document, report, "");
      } else if (item.kind === "file") {
        await runFiles([{ ...item.file, slot: item.slot }], document, report, "");
      } else if (item.kind === "group") {
        const root = sectionRoot(item.section) || document;
        await runCells(item.cells, root, report, `${item.key}: `);
      } else if (item.kind === "sit-doc") {
        await fillSitDocument(report);
      } else if (item.kind === "fmcs-sit") {
        fmcsSit(report);
      } else if (item.kind === "fmcs-air-residency") {
        fmcsAirResidency(item.value, report);
      } else if (item.kind === "note-empty") {
        report.empty.push(item.key);
      } else if (item.kind === "fmcs-raw-materials") {
        // A save reloads the page: the rest of this step is filled on the next load.
        if (await fmcsRawMaterials(item.rows, report)) return report;
      } else if (item.kind === "fmcs-lab-rows") {
        await fmcsLabRows(item.rows, report);
      } else if (item.kind === "report-rows") {
        const rows = planReportRows(item.samples, document.getElementById("productVarirtyDescription"));
        if (rows.extra) report.filled.push(rows.extra);
        for (const row of rows.list) await fillReportRow(row, report);
      } else if (item.kind === "file-rows") {
        // Rows of (file name, PDF): ids <prefix>0, <prefix>1 …; the table's own "add" control appends the next row.
        const isVisible = (el) => el && el.getBoundingClientRect().width > 0;
        for (let i = 0; i < item.files.length; i += 1) {
          const f = item.files[i];
          const name = `${item.key} ${i + 1}: ${f.label || f.fileName}`;
          let input = document.getElementById(`${item.prefix}${i}`);
          if (!input && i > 0) {
            const prev = document.getElementById(`${item.prefix}${i - 1}`);
            const table = prev && prev.closest("table");
            const add = table
              ? Array.from(table.querySelectorAll("[onclick], button")).find((el) => {
                  const b = `${el.getAttribute("onclick") || ""} ${el.id || ""} ${String(el.className || "")} ${el.title || ""}`;
                  return /add/i.test(b) && !/delet|remov|trash/i.test(b) && isVisible(el);
                })
              : null;
            if (add) {
              add.click();
              await sleep(900);
              input = document.getElementById(`${item.prefix}${i}`);
            }
          }
          if (!input) {
            report.missing.push(`${name} — no row for it (add it yourself)`);
            break;
          }
          // Manak: otherInformationFileName# (same row as otherInformationFile#); "+" = addOtherInformation().
          const tr = input.closest("tr");
          const nameBox =
            document.getElementById(`${item.prefix}Name${i}`) ||
            (tr && Array.from(tr.querySelectorAll("input[type='text'], textarea")).find(isVisible));
          if (nameBox) {
            const res = setValue(nameBox, f.label || f.fileName);
            if (String(res).startsWith("too-long")) setValue(nameBox, (f.label || f.fileName).slice(0, Number(String(res).split(":")[1]) || 50));
          } else {
            report.missing.push(`${name} — file name box`);
          }
          const res = await setFile(input, f);
          if (res === "filled") report.filled.push(f.__qeNote ? `${name} (${f.__qeNote})` : name);
          else if (res !== "same") report.missing.push(`${name} (${res})`);
          await sleep(300);
        }
      } else if (item.kind === "indexed") {
        const i = item.index;
        const prefix = `${item.key}: `;
        if (item.cells.length && !document.getElementById(`${item.cells[0].idPrefix}${i}`)) {
          const add = Array.from(document.querySelectorAll("[onclick]")).find((e) => item.add.test(e.getAttribute("onclick") || ""));
          if (add) {
            add.click();
            await sleep(900);
          }
        }
        for (const cell of item.cells) {
          const el = document.getElementById(`${cell.idPrefix}${i}`);
          if (!norm(cell.value)) {
            if (!cell.optional) report.empty.push(`${prefix}${cell.key}`);
          }
          else if (!el) report.missing.push(`${prefix}${cell.key}`);
          else if (cell.optionValue && el.tagName === "SELECT" && Array.from(el.options).some((o) => o.value === cell.optionValue)) {
            // Exact option by code (e.g. lab OSL code) — names are ambiguous on Manak.
            if (el.value !== cell.optionValue) {
              el.value = cell.optionValue;
              el.dispatchEvent(new Event("change", { bubbles: true }));
              nudgePage(el);
              report.filled.push(`${prefix}${cell.key}`);
            }
          } else {
            const res = setValue(el, cell.value);
            if (res === "filled") report.filled.push(`${prefix}${cell.key}`);
            else if (res === "no-option") report.missing.push(`${prefix}${cell.key} (no option "${cell.value}")`);
            else if (String(res).startsWith("too-long")) {
              report.missing.push(`${prefix}${cell.key} is ${String(cell.value).length} characters — Manak allows ${String(res).split(":")[1]}; shorten it in Consultancy Pro`);
            }
          }
        }
        for (const f of item.files || []) {
          const el = document.getElementById(`${f.idPrefix}${i}`);
          if (!el) {
            report.missing.push(`${prefix}${f.label || "file"}`);
            continue;
          }
          const res = await setFile(el, f);
          if (res === "filled") report.filled.push(`${prefix}${f.label || "file"}${f.__qeNote ? ` (${f.__qeNote})` : ""}`);
          else if (res !== "same") report.missing.push(`${prefix}${f.label || "file"} (${res})`);
        }
      } else if (item.kind === "row") {
        if (item.id && pageHasValue(item.id)) {
          report.skipped.push(`${item.key} (already listed)`);
          continue;
        }
        const root = sectionRoot(item.section) || document;
        await runCells(item.cells, root, report, `${item.key}: `);
        await runFiles(item.files, root, report, `${item.key}: `);
        const add = findAddButton(root, item.add);
        if (add) {
          add.click();
          report.filled.push(`${item.key}: Add clicked`);
          await sleep(1200);
          document.querySelectorAll("input, select, textarea").forEach((el) => {
            el.__qeUsed = false;
          });
        } else {
          report.missing.push(`${item.key}: Add button`);
        }
      }
    }
    return report;
  }

  /* ───────── panel ───────── */

  let panelHost = null;

  function panel() {
    if (panelHost && panelHost.isConnected) return panelHost.shadowRoot;
    panelHost = document.createElement("div");
    panelHost.id = "qe-newapp-panel";
    panelHost.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:2147483646;";
    const root = panelHost.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        .box{width:340px;max-height:60vh;overflow:auto;background:#fffaf0;border:2px solid #b45309;
          font:12px/1.4 system-ui,sans-serif;color:#1c1917;box-shadow:0 6px 24px rgba(0,0,0,.25)}
        .hd{background:#292524;color:#fcd34d;padding:6px 10px;font-weight:700;display:flex;justify-content:space-between;align-items:center}
        .bd{padding:8px 10px}
        .row{display:flex;gap:6px;margin-top:8px}
        button{font:600 12px system-ui;border:1px solid #92400e;background:#fff;color:#92400e;padding:4px 8px;cursor:pointer}
        button.pri{background:#b45309;color:#fff}
        ul{margin:4px 0 6px 16px;padding:0}
        .ok{color:#166534}.miss{color:#b91c1c}.mut{color:#57534e}
        .x{background:none;border:0;color:#fcd34d;font-size:16px;padding:0 4px}
      </style>
      <div class="box">
        <div class="hd"><span id="t">QE · New Application</span><button class="x" id="min" title="Hide">–</button></div>
        <div class="bd" id="b"></div>
      </div>`;
    root.getElementById("min").addEventListener("click", () => {
      const b = root.getElementById("b");
      b.style.display = b.style.display === "none" ? "" : "none";
    });
    (document.body || document.documentElement).appendChild(panelHost);
    return root;
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }

  function renderPanel(data, step, report, busy) {
    const root = panel();
    root.getElementById("t").textContent = `QE · New Application${data.firmName ? ` · ${data.firmName}` : ""}`;
    const list = (items, cls) => (items.length ? `<ul class="${cls}">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "");
    let html = `<div class="mut">${esc(data.isNumber || "")}${data.applicationNumber ? ` · App ${esc(data.applicationNumber)}` : ""}</div>`;
    if (!step) {
      html += `<p>${report && report.note ? esc(report.note) : "Opening Draft Applications / Apply for new licence for this IS…"}</p>`;
    } else if (busy && report && report.note) {
      html += `<p><b>${esc(step.title)}</b> — ${esc(report.note)}</p>${list(report.filled, "ok")}`;
    } else if (step.id === "preview") {
      html += `<p><b>Preview reached — New Application is now OFF.</b> Check every row and file on this page, then click <b>Proceed to Payment</b> yourself. The extension never pays or submits.</p>`;
    } else if (busy) {
      html += `<p><b>${esc(step.title)}</b> — filling…</p>`;
    } else if (report) {
      html += `<p><b>${esc(step.title)}</b> — ${report.filled.length} filled, ${report.missing.length} not found.</p>`;
      html += list(report.filled, "ok");
      if (report.portal && report.portal.length) html += `<div class="miss">Manak said:</div>${list(report.portal, "miss")}`;
      if (report.missing.length) html += `<div class="miss">Not found / needs you:</div>${list(report.missing, "miss")}`;
      if (report.skipped.length) html += `<div class="mut">Already on page:</div>${list(report.skipped, "mut")}`;
      if (report.empty.length) html += `<div class="mut">No data in Consultancy Pro:</div>${list(report.empty, "mut")}`;
      if (["manufacturing", "testing", "packaging", "management", "test-reports"].includes(step.id)) {
        const miss = (data.missingFiles || []).filter((f) => f.step === step.id);
        if (miss.length) html += `<div class="miss">Upload yourself (not stored as a file):</div>${list(miss.map((f) => f.label), "miss")}`;
      }
      html += report.advancing
        ? `<p class="ok"><b>Step complete — clicking Next…</b></p>`
        : `<p class="miss"><b>Stopped on this step.</b> Fix the items above, then click <b>Next</b> on the portal — the next step fills automatically.</p>`;
    }
    html += `<div class="row">${step && step.id !== "preview" ? '<button class="pri" id="again">Fill this step again</button>' : ""}<button id="copy" title="Copies this page's field names and labels (no values) to paste to Claude">Copy fields for Claude</button><button id="off">Turn OFF</button></div><div class="mut" id="copied"></div>`;
    root.getElementById("b").innerHTML = html;
    root.getElementById("copy").addEventListener("click", () => {
      const text = fieldDump(step);
      const done = (ok) => {
        root.getElementById("copied").textContent = ok
          ? "Copied — paste it to Claude."
          : "Could not copy — select the text below and copy it.";
      };
      navigator.clipboard.writeText(text).then(
        () => done(true),
        () => {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.cssText = "width:100%;height:120px;font:11px monospace";
          root.getElementById("copied").after(ta);
          ta.select();
          done(false);
        },
      );
    });
    const again = root.getElementById("again");
    if (again) again.addEventListener("click", () => safeRun(true));
    root.getElementById("off").addEventListener("click", () => {
      chrome.storage.local.set({ qeManakNewApp: false, qeManakNewAppEnabled: false, newAppFill: null, newAppLog: null });
      if (panelHost) panelHost.remove();
    });
  }

  /** Page structure for tuning the field map: names, ids, labels, options, buttons — never typed values. */
  function fieldDump(step) {
    const cut = (v, n) => norm(v).slice(0, n || 80);
    const out = {
      page: location.pathname,
      step: step ? step.id : "unknown",
      headings: Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, legend, .card-header, .panel-heading"))
        .filter(visible)
        .map((h) => cut(h.innerText, 60))
        .filter(Boolean)
        .slice(0, 40),
      fields: Array.from(document.querySelectorAll("input, select, textarea"))
        .filter((el) => el.type !== "hidden" && (visible(el) || el.type === "file"))
        .map((el) => {
          const f = { tag: el.tagName.toLowerCase(), type: el.type || "", name: el.name || "", id: el.id || "", label: cut(labelTextFor(el), 120) };
          if (el.tagName === "SELECT") f.options = Array.from(el.options).slice(0, 25).map((o) => cut(o.text, 50));
          if (el.type === "radio" || el.type === "checkbox") f.value = cut(el.value, 30);
          if (el.disabled || el.readOnly) f.locked = true;
          return f;
        })
        .slice(0, 250),
      buttons: Array.from(document.querySelectorAll("button, input[type=button], input[type=submit], a.btn"))
        .filter(visible)
        .map((b) => ({ text: cut(b.innerText || b.value, 40), id: b.id || "", onclick: cut(b.getAttribute("onclick") || "", 60) }))
        .filter((b) => b.text || b.id)
        .slice(0, 80),
    };
    return `QE-MANAK-FIELDS ${JSON.stringify(out)}`;
  }

  function signedIn() {
    if (/ebislogin/i.test(location.pathname)) return false;
    // After sign-in Manak's home is /MANAK/login too — a Logout link and no password box means signed in.
    const pass = document.querySelector("input[type='password']");
    const passVisible = pass && pass.getBoundingClientRect().width > 0;
    return Boolean(document.querySelector("a[href*='logout' i]")) && !passVisible;
  }

  /* ───────── main ───────── */

  let running = false;
  let finished = false;

  const NAV_KEY = "qeNewAppNavCount";

  function navBudget() {
    const n = Number(sessionStorage.getItem(NAV_KEY) || "0");
    if (n >= 6) return false;
    sessionStorage.setItem(NAV_KEY, String(n + 1));
    return true;
  }

  /** Edit (pencil) control in a draft row — never the delete (bin) icon. null when unsure. */
  function draftEditControl(row) {
    const blob = (el) =>
      [el.getAttribute("onclick"), el.getAttribute("href"), String(el.className || ""), el.title, el.getAttribute("alt"), el.getAttribute("src"), el.id]
        .filter(Boolean)
        .join(" ");
    const hits = Array.from(row.querySelectorAll("a, button, i, span, img")).filter((el) => {
      const b = blob(el);
      return /edit|pencil|update|modify/i.test(b) && !/delet|remov|trash|bin\b|cancel/i.test(b);
    });
    // Prefer the clickable wrapper (a / button) over an inner icon.
    const clickable = hits.find((el) => el.tagName === "A" || el.tagName === "BUTTON") || hits[0];
    return clickable || null;
  }

  /**
   * Signed in but not on a licence step: Draft list → open this IS's draft (edit), else
   * Product Certification → Apply for new licence. Returns a panel message.
   */
  /** FMCS portal: Dashboard → Draft Applications → this draft's Edit, else Dashboard → Apply for new licence. */
  function autoNavigateFmcs(data) {
    const path = location.pathname;
    const isKey = low((data.general && data.general.isLabel) || data.isNumber || "").replace(/\s+/g, "").replace(/:.*$/, "");
    const appNo = String(data.applicationNumber || "").replace(/\D/g, "");
    if (/FMCS_ApplicantSaveAsDraft/i.test(path)) {
      const all = Array.from(document.querySelectorAll("table tbody tr, table tr")).filter((tr) => tr.querySelector("a"));
      const byApp = appNo ? all.filter((tr) => Array.from(tr.querySelectorAll("td")).some((td) => norm(td.innerText) === appNo)) : [];
      const rows = byApp.length ? byApp : all.filter((tr) => low(tr.innerText).replace(/\s+/g, "").includes(isKey));
      if (rows.length > 1) return `More than one draft for ${data.isNumber} — open the right one (Edit) yourself.`;
      if (rows.length === 1) {
        const edit = Array.from(rows[0].querySelectorAll("a")).find((a) => /^\s*edit\s*$/i.test(a.innerText || "") || /GeneralInfomationForm/i.test(a.getAttribute("href") || ""));
        if (!edit) return "Found the draft — click its Edit link.";
        if (!navBudget()) return "Stopped automatic navigation — open the draft yourself.";
        edit.click();
        return `Opening draft ${appNo || data.isNumber}…`;
      }
      sessionStorage.setItem("qeNewAppWantNew", "1");
      if (!navBudget()) return "Stopped automatic navigation — open Apply for new licence yourself.";
      location.href = "/FMCS/FMCS_ApplicantDashBoard";
      return "No draft for this IS — opening Apply for new licence…";
    }
    if (/FMCS_ApplicantDashBoard/i.test(path) || /\/FMCS\/login\/?$/i.test(path)) {
      if (sessionStorage.getItem("qeNewAppWantNew") === "1") {
        const apply = Array.from(document.querySelectorAll("a")).find((a) => /apply\s*for\s*new\s*licen/i.test(a.innerText || ""));
        if (!apply) return "Click Apply for new licence.";
        if (!navBudget()) return "Stopped automatic navigation — click Apply for new licence yourself.";
        sessionStorage.removeItem("qeNewAppWantNew");
        apply.click();
        return "Opening Apply for new licence…";
      }
      if (!navBudget()) return "Stopped automatic navigation — open Draft Applications yourself.";
      location.href = "/FMCS/FMCS_ApplicantSaveAsDraft";
      return "Checking Draft Applications…";
    }
    return "";
  }

  function autoNavigate(data) {
    if (FMCS) return autoNavigateFmcs(data);
    const path = location.pathname;
    const isKey = low((data.general && data.general.isLabel) || data.isNumber || "").replace(/\s+/g, "");
    if (/ApplicantPCSaveAsDraft/i.test(path)) {
      const rows = Array.from(document.querySelectorAll("table tbody tr")).filter((tr) =>
        low(tr.innerText).replace(/\s+/g, "").includes(isKey),
      );
      if (rows.length > 1) return "More than one draft for this IS — open the right one (edit) yourself.";
      if (rows.length === 1) {
        const edit = draftEditControl(rows[0]);
        if (!edit) return "Found the draft for this IS — click its edit (pencil) icon.";
        if (!navBudget()) return "Stopped automatic navigation — open the draft yourself.";
        edit.click();
        return "Opening the existing draft…";
      }
      sessionStorage.setItem("qeNewAppWantNew", "1");
      if (!navBudget()) return "Stopped automatic navigation — open Apply for new licence yourself.";
      location.href = "/MANAK/ApplicantPC";
      return "No draft for this IS — opening Apply for new licence…";
    }
    if (/ApplicantPC$/i.test(path) || /\/ApplicantPC\b/i.test(path)) {
      if (sessionStorage.getItem("qeNewAppWantNew") === "1") {
        const apply = Array.from(document.querySelectorAll("a")).find((a) => /apply\s*for\s*new\s*licen/i.test(a.innerText || ""));
        if (!apply) return "Click Apply for new licence.";
        if (!navBudget()) return "Stopped automatic navigation — click Apply for new licence yourself.";
        sessionStorage.removeItem("qeNewAppWantNew");
        apply.click();
        return "Opening Apply for new licence…";
      }
      if (!navBudget()) return "Stopped automatic navigation — open Draft Applications yourself.";
      location.href = "/MANAK/ApplicantPCSaveAsDraft";
      return "Checking Draft Applications for this IS…";
    }
    if (/\/login$|\/home|dashboard/i.test(path)) {
      if (!navBudget()) return "Stopped automatic navigation — open Product Certification yourself.";
      location.href = "/MANAK/ApplicantPC";
      return "Opening Product Certification…";
    }
    return "";
  }

  /** Click the step's Next and watch for a Manak validation message (page stays) or a new page. */
  function autoNext(data, step, report) {
    const next = document.getElementById("next") || document.getElementById("save");
    if (!next || !/nextfunction|submit/i.test(next.getAttribute("onclick") || "")) {
      report.missing.push("Next button");
      renderPanel(data, step, report, false);
      return;
    }
    alertCapture(true);
    renderPanel(data, step, { ...report, advancing: true }, false);
    next.click();
    // A successful Next navigates (this script is gone); still here = Manak refused.
    setTimeout(() => {
      const log = document.documentElement.getAttribute("data-qe-newapp-alert-log") || "";
      alertCapture(false);
      report.portal = log ? log.split("\n").filter(Boolean) : ["Manak did not move to the next step."];
      report.stopped = true;
      renderPanel(data, step, report, false);
    }, 15000);
  }

  async function finishAtPreview(data) {
    finished = true;
    renderPanel(data, { id: "preview", title: "Preview" }, null, false);
    // Done: switch New Application OFF and leave the application for review.
    await chrome.storage.local.set({
      qeManakNewApp: false,
      qeManakNewAppEnabled: false,
      newAppFill: null,
      newAppLog: { step: "preview", message: "Reached Preview — New Application turned OFF for review", at: Date.now() },
    });
    chrome.runtime.sendMessage({ type: "QE_MANAK_IDLE" }, () => void chrome.runtime.lastError);
  }

  /**
   * After the extension is reloaded, scripts left in already-open tabs lose their connection ("Extension context
   * invalidated"); they stop quietly instead of throwing. Refreshing the tab loads the new script.
   */
  const alive = () => {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  };

  function safeRun(force) {
    if (!alive()) return;
    run(force).catch((error) => {
      if (!/context invalidated/i.test(String(error && error.message))) console.warn("QE:", error);
    });
  }

  async function run(force) {
    if (running || finished) return;
    if (/ebislogin/i.test(location.pathname)) return;
    // Test Request / QR / Test Sample pages belong to the other sections — never fill them here.
    if (/testRequest|QrCode|TestSample|knowfees/i.test(location.pathname)) {
      if (panelHost) panelHost.remove();
      return;
    }
    const store = await chrome.storage.local.get(["qeManakNewApp", "qeManakNewAppEnabled", "newAppFill"]);
    // Armed from Manak Assist while already signed in (no captcha round): any non-login Manak
    // page with a logged-in session means sign-in is done.
    if (store.qeManakNewApp === true && store.qeManakNewAppEnabled !== true && store.newAppFill && signedIn()) {
      await chrome.storage.local.set({ qeManakNewAppEnabled: true });
      store.qeManakNewAppEnabled = true;
    }
    if (store.qeManakNewAppEnabled !== true || !store.newAppFill) {
      if (panelHost) panelHost.remove();
      return;
    }
    const data = store.newAppFill;
    const step = detectStep();
    if (step && step.id === "preview") {
      await finishAtPreview(data);
      return;
    }
    if (!step) {
      const note = signedIn() ? autoNavigate(data) : "";
      renderPanel(data, null, note ? { note } : null, false);
      return;
    }
    sessionStorage.removeItem(NAV_KEY);
    // "Fill this step again": raw materials Manak did not list get one more Save.
    if (force) Object.keys(sessionStorage).filter((k) => k.startsWith("qeFmcsRawTry|")).forEach((k) => sessionStorage.removeItem(k));
    const key = `qeNewAppDone|${location.pathname}|${step.id}`;
    if (!force && sessionStorage.getItem(key) === "1") {
      renderPanel(data, step, window.__qeNewAppLastReport || null, false);
      return;
    }
    running = true;
    renderPanel(data, step, null, true);
    try {
      const report = await runStep(step, data);
      window.__qeNewAppLastReport = report;
      if (report.reloading) {
        // FMCS raw material saved: Manak reloads this step; the next load carries on (not marked done).
        renderPanel(data, step, { ...report, note: "Raw material saved — the page reloads and the next one follows." }, true);
        return;
      }
      sessionStorage.setItem(key, "1");
      chrome.storage.local.set({
        newAppLog: {
          step: step.id,
          message: `${step.title}: ${report.filled.length} filled, ${report.missing.length} not found`,
          missing: report.missing,
          at: Date.now(),
        },
      });
      // Clean step → Next automatically. Anything missing or a Manak message → stop for the user.
      if (!force && report.missing.length === 0 && !(report.portal && report.portal.length)) {
        autoNext(data, step, report);
      } else {
        report.stopped = true;
        renderPanel(data, step, report, false);
      }
    } finally {
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "QE_NEWAPP_REFRESH") safeRun(false);
    if (msg.type === "QE_MANAK_IDLE" && panelHost) panelHost.remove();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.qeManakNewAppEnabled || changes.newAppFill) safeRun(false);
  });

  // Steps render after page scripts; give them a moment.
  setTimeout(() => safeRun(false), 1500);
})();
