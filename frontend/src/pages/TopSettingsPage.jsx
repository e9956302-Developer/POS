import { Palette } from "lucide-react";

// One layout direction for every portal. Emerald Light and Dark are switched
// with the Day/Night toggle in the header; there is no layout picker.
export function TopSettingsPage() {
  return (
    <div className="top-settings-page">
      <div className="page-header" style={{ marginBottom: "1.5rem" }}>
        <div>
          <h2 style={{ margin: "0 0 0.25rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Palette size={18} strokeWidth={1.5} aria-hidden="true" /> Platform settings
          </h2>
          <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
            One layout for all companies, branches, and portals.
          </p>
        </div>
      </div>
      <div className="section-card">
        <h3 style={{ marginTop: 0 }}>Appearance</h3>
        <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
          Emerald Light is the Day theme and Dark is the Night theme. Each user
          switches with the Day/Night toggle in the header, and the choice is
          saved for that user. There are no other themes or layouts to apply.
        </p>
      </div>
    </div>
  );
}
