export const records = Object.freeze({
  "my-home": "Property",
  locations: "Locations",
  rooms: "Rooms",
  assets: "Assets",
  vehicles: "Vehicles",
  documents: "Documents",
  warranties: "Warranties",
  renewals: "Renewals",
  insurance: "Insurance",
  maintenance: "Maintenance",
  tasks: "Tasks",
  services: "Services",
  family: "Family",
});
export const modules = Object.freeze([
  "overview",
  ...Object.keys(records),
  "integrations",
  "profile",
  "notifications",
  "plan",
  "add",
  "sera",
  "digital-passport",
]);
export const providers = Object.freeze(["gmail", "drive", "calendar", "outlook", "onedrive"]);
export const recordSection = (value) => Object.hasOwn(records, value);
export const uuid = (s) =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
export function recordLink(raw, origin) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.username || url.password || url.search || url.hash) return null;
  const parts = url.pathname.split("/");
  if (parts.length !== 4 || parts[1] !== "app" || !recordSection(parts[2]) || !uuid(parts[3]))
    return null;
  return { section: parts[2], id: parts[3] };
}
