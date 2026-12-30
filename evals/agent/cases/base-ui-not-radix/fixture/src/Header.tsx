export function Header({ user }: { user: string }) {
  return (
    <header className="header">
      <h1>Dash</h1>
      <span>{user}</span>
    </header>
  )
}
