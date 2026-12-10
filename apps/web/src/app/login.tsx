import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Brand, Icon } from '../shared/ui/icons';
import type { Controller } from '../useInventory';

/** The anonymous screen: the one surface that is not a hash of the route table. */
export default function Login({ state }: { state: Controller }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const userInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (state.focusLogin) userInput.current?.focus(); }, [state.focusLogin]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (state.authBusy) return;
    const submitted = password;
    setPassword(''); setVisible(false);
    void state.login(username, submitted);
  }
  return <div className="login-page">
    <header className="login-header"><Brand /><span className="internal"><i />Sistema Interno</span></header>
    <main className="login-main">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-intro"><span className="logo">L</span><h1 id="login-title">Iniciar sesión</h1><p>Acceso para personal autorizado</p></div>
        <form onSubmit={submit} aria-busy={state.authBusy}>
          <label htmlFor="username">Usuario</label>
          <input ref={userInput} id="username" name="username" autoComplete="username" placeholder="Ingresá tu usuario" required value={username} onChange={e => setUsername(e.target.value)} />
          <label htmlFor="password">Contraseña</label>
          <div className="password-field"><input id="password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" placeholder="Ingresá tu contraseña" required value={password} onChange={e => setPassword(e.target.value)} />
            <button type="button" className="eye" aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'} aria-pressed={visible} onClick={() => setVisible(v => !v)}><Icon name="eye" /></button></div>
          <div className="login-notice"><Icon name="info" /><p>Tu cuenta tiene una ubicación asignada según el perfil operativo registrado.</p></div>
          {state.authNotice && <p className="message" role="status">{state.authNotice}</p>}
          {state.formError && <p className="message" role="alert">{state.formError}</p>}
          {state.authBusy && <p className="message" role="status">Verificando sesión…</p>}
          {!state.session && !state.authBusy && <button type="button" className="refresh" onClick={() => void state.retrySession()}>Reintentar conexión</button>}
          <button className="primary login-submit" type="submit" disabled={state.authBusy || !state.session}>Iniciar sesión<Icon name="arrow" /></button>
        </form>
      </section>
    </main>
    <footer className="login-footer"><span>Luson Baterías • Plataforma Operativa de Inventario y Transferencias</span><span>Uso interno restringido</span></footer>
  </div>;
}
