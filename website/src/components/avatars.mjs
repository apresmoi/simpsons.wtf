import { normalizeName } from "../editor/compiler.mjs";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function hue(s) {
  let h = 0;
  for (const ch of normalizeName(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}
// Caras originales en SVG local: se distinguen por peinado, color de pelo y accesorios (el nombre siempre está al lado).
const FACES = {
  homero: {
    hair: "#7c7f86",
    style: "receding",
    skin: "#f1c9a0",
    shirt: "#e9e6dc",
    stubble: true,
  },
  marge: { hair: "#2f6f8f", style: "bun", skin: "#f3d0b0", shirt: "#7fbf8e" },
  bart: { hair: "#9a5b2a", style: "messy", skin: "#efc29a", shirt: "#e0613f" },
  lisa: {
    hair: "#e2b33c",
    style: "pigtails",
    skin: "#f4cfac",
    shirt: "#e2763f",
  },
  maggie: { hair: "#e2b33c", style: "tuft", skin: "#f6d6b8", shirt: "#7ea6d8" },
  milhouse: {
    hair: "#4d3f78",
    style: "part",
    skin: "#f2cdb0",
    shirt: "#c6534a",
    glasses: true,
  },
  abuelo: {
    hair: "#d9d9d9",
    style: "receding",
    skin: "#ecc7a6",
    shirt: "#b7a98f",
    glasses: true,
  },
  abe: {
    hair: "#d9d9d9",
    style: "receding",
    skin: "#ecc7a6",
    shirt: "#b7a98f",
    glasses: true,
  },
  burns: {
    hair: "#bdbdbd",
    style: "receding",
    skin: "#e9cfb4",
    shirt: "#4b5a6b",
  },
  flanders: {
    hair: "#6a4a2e",
    style: "part",
    skin: "#f0c8a2",
    shirt: "#5f9b5f",
    glasses: true,
    mustache: true,
  },
  moe: { hair: "#4a4a4a", style: "messy", skin: "#e3b894", shirt: "#7a7a7a" },
  apu: {
    hair: "#1f1f1f",
    style: "part",
    skin: "#b98a63",
    shirt: "#4f7f6a",
    mustache: true,
  },
};
function faceSpec(name) {
  const k = normalizeName(name);
  if (FACES[k]) return FACES[k];
  const first = k.split(" ")[0];
  if (FACES[first]) return FACES[first];
  const h = hue(name || "?");
  return {
    hair: `hsl(${h} 35% 34%)`,
    style: ["messy", "part", "bun", "pigtails"][h % 4],
    skin: "#ecc8a4",
    shirt: `hsl(${(h + 140) % 360} 32% 46%)`,
  };
}
const CAP =
  "M7 16.5c0-6.2 4-9.5 9-9.5s9 3.3 9 9.5c-2.3-2.6-5.4-3.8-9-3.8s-6.7 1.2-9 3.8z";
const CHARACTER_FACES = {
  bart: '<path d="M8 23V6l3 2 2-4 3 3 3-3 2 4 3-2v18l-5 4h-6z" fill="#ffd72e"/><path d="M10 31v-5h12v5" fill="#ef633f"/>',
  homero:
    '<path d="M7 23V14C7 2 25 2 25 14v9l-5 6h-8z" fill="#ffd72e"/><path d="M11 8q-1-6 4-5m1 5q-1-6 4-4" fill="none"/><path d="M8 31l3-5h11l3 5" fill="white"/><ellipse cx="17" cy="23" rx="8" ry="5" fill="#c6a16c"/>',
  marge:
    '<path d="M8 20V8C5 4 9 1 12 3c1-3 6-3 7 0 5-2 8 2 5 5v13z" fill="#3575b8"/><path d="M9 23v-9q7-4 14 0v9l-5 5h-4z" fill="#ffd72e"/><path d="M8 32l3-6h11l3 6" fill="#7cbd4d"/><path d="M11 27h11" stroke="#ef4b36" stroke-width="3"/>',
  lisa: '<path d="M6 13L2 9l7-1 1-7 5 5 5-5 2 7 7-1-3 7 5 4-7 3 1 7-7-3-5 5-3-7-7 1 3-7z" fill="#ffd72e"/><path d="M9 32l4-7h7l5 7" fill="#eb5c3f"/><path d="M11 26l3 2 3-1 3 1 3-2" fill="none" stroke="white" stroke-width="2"/>',
  milhouse:
    '<path d="M7 19V9q2-8 10-6 11-2 10 13l-4 6z" fill="#3f71bb"/><path d="M8 23V13q7 1 15-4v15l-6 5-7-3z" fill="#ffd72e"/><path d="M8 32l3-6h11l4 6" fill="#bd90c9"/>',
};
function characterFaceSvg(name) {
  const key = normalizeName(name).split(" ")[0],
    body = CHARACTER_FACES[key];
  if (!body) return null;
  const eyeY = key === "marge" ? 18 : 16;
  const glasses =
    key === "milhouse"
      ? `<g fill="none" stroke="#dc483e" stroke-width="1.8"><circle cx="12" cy="${eyeY}" r="4.2"/><circle cx="20" cy="${eyeY}" r="4.2"/><path d="M16 ${eyeY}h.3"/></g>`
      : "";
  return `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#293341"/><g stroke="#353026" stroke-width=".85" stroke-linejoin="round">${body}<g fill="white"><ellipse cx="12" cy="${eyeY}" rx="4" ry="4.5"/><ellipse cx="20" cy="${eyeY}" rx="4" ry="4.5"/></g><g fill="#222" stroke="none"><circle cx="13" cy="${eyeY}" r="1.1"/><circle cx="21" cy="${eyeY}" r="1.1"/></g><path d="M16 ${eyeY + 2}q6-1 5 3h-5" fill="#ffd72e"/><path d="M12 24q5 3 10-1" fill="none"/>${glasses}</g></svg>`;
}
export function faceSvg(name) {
  const character = characterFaceSvg(name);
  if (character) return character;
  const f = faceSpec(name),
    hair = f.hair;
  const back =
    f.style === "pigtails"
      ? `<circle cx="6.3" cy="16.5" r="3.2" fill="${hair}"/><circle cx="25.7" cy="16.5" r="3.2" fill="${hair}"/>`
      : "";
  let top = "";
  if (f.style === "bun")
    top = `<ellipse cx="16" cy="6.2" rx="4.6" ry="4" fill="${hair}"/><path d="${CAP}" fill="${hair}"/>`;
  else if (f.style === "messy")
    top = `<path d="M7 16.5c-.4-6.6 3.6-10 9-10s9.6 3.4 9 10l-2.2-3.4-2 2-2-3-2.4 2.4-2-3-2.3 2.6-2-2.6z" fill="${hair}"/>`;
  else if (f.style === "part")
    top = `<path d="M7 17c0-6.4 4-10 9-10s9 3.4 9 9.6c-1.4-3-3.6-5-7-5.2-3.6.6-7.8 2.6-11 5.6z" fill="${hair}"/>`;
  else if (f.style === "receding")
    top = `<path d="M7.4 19.5c-.4-3.4.2-5.6 1.6-7v7zM24.6 19.5c.4-3.4-.2-5.6-1.6-7v7z" fill="${hair}"/>`;
  else if (f.style === "tuft")
    top = `<path d="M14.5 8.5c.5-2 1.5-3 3-3.2-.8 1-1 2-.6 3.2z" fill="${hair}"/>`;
  else if (f.style === "pigtails") top = `<path d="${CAP}" fill="${hair}"/>`;
  const stubble = f.stubble
    ? '<path d="M9.6 21.2c1.2 4.4 3.8 6.4 6.4 6.4s5.2-2 6.4-6.4c-1.8 1.6-4 2.4-6.4 2.4s-4.6-.8-6.4-2.4z" fill="rgba(90,80,70,.32)"/>'
    : "";
  const glasses = f.glasses
    ? '<g fill="none" stroke="#2b2d31" stroke-width="1"><circle cx="12.8" cy="17.4" r="2.5"/><circle cx="19.2" cy="17.4" r="2.5"/><path d="M15.3 17.4h1.4"/></g>'
    : "";
  const stache = f.mustache
    ? `<path d="M12.8 21.4c1.2-.9 2.3-.9 3.2 0 .9-.9 2-.9 3.2 0-1 .9-2.2 1.2-3.2.5-1 .7-2.2.4-3.2-.5z" fill="${hair}"/>`
    : "";
  return `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#2a2d33"/>
    <path d="M5 33c.8-4.6 5-7 11-7s10.2 2.4 11 7z" fill="${f.shirt}"/>${back}
    <ellipse cx="16" cy="18" rx="9" ry="9.8" fill="${f.skin}"/>${stubble}${top}
    <circle cx="12.8" cy="17.4" r="1.15" fill="#2b2d31"/><circle cx="19.2" cy="17.4" r="1.15" fill="#2b2d31"/>${glasses}
    ${stache || '<path d="M13.4 22.2c1.7 1.4 3.5 1.4 5.2 0" fill="none" stroke="#7a4a3a" stroke-width="1.1" stroke-linecap="round"/>'}</svg>`;
}
const PAUSE_SVG =
  '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#22303f"/><rect x="11" y="10" width="3.4" height="12" rx="1" fill="#b9c3d6"/><rect x="17.6" y="10" width="3.4" height="12" rx="1" fill="#b9c3d6"/></svg>';
const ACTION_SVG =
  '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#3a3524"/><rect x="8" y="11" width="16" height="11" rx="2" fill="none" stroke="#d9d2b4" stroke-width="1.6"/><path d="M14 13.8v5.4l4.4-2.7z" fill="#d9d2b4"/></svg>';
const GRIP_SVG =
  '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></g></svg>';
const MORE_SVG =
  '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></g></svg>';
