// The settings screen today: one plain list of toggles with no grouping.
export function Settings({
  values,
  onChange,
}: {
  values: Record<string, boolean>
  onChange: (k: string, v: boolean) => void
}) {
  return (
    <div>
      <h1>Settings</h1>
      {Object.entries(values).map(([key, on]) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => onChange(key, e.target.checked)}
          />{" "}
          {key}
        </label>
      ))}
    </div>
  )
}
