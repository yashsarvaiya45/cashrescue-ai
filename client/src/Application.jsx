import { useEffect, useState, useSyncExternalStore } from 'react';
import { Dashboard } from './Dashboard.jsx';
import { LandingPage, landingSections } from './LandingPage.jsx';
import { ApiContext, WorkspacePausedContext } from './auth/ApiContext.jsx';
import { AuthPage, SessionScreen } from './auth/AuthPages.jsx';
import { createSessionController } from './auth/session-controller.js';

export function Application({ sessionController, Workspace = Dashboard }) {
  const [controller] = useState(() => sessionController ?? createSessionController());
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [route, setRoute] = useState(() => window.location.hash.slice(1));
  const [registrationNotice, setRegistrationNotice] = useState('');
  const onLanding = landingSections.includes(route) || (route === '' && (state.publicDemo || state.phase === 'anonymous'));
  useEffect(() => {
    const disconnect = controller.connect(); void controller.bootstrap();
    return disconnect;
  }, [controller]);
  useEffect(() => {
    const changed = () => { controller.cancelForm(); setRegistrationNotice(''); setRoute(window.location.hash.slice(1)); };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [controller]);
  useEffect(() => {
    if (state.phase === 'anonymous' && !onLanding && !['login', 'register'].includes(route)) {
      window.history.replaceState(null, '', '#login'); setRoute('login');
    } else if (state.phase === 'authenticated' && ['login', 'register', ''].includes(route)) {
      window.history.replaceState(null, '', '#overview'); setRoute('overview');
    }
  }, [state.phase, route, onLanding]);
  if (onLanding && ['anonymous', 'authenticated', 'legacy', 'suspended', 'rechecking'].includes(state.phase)) {
    return <LandingPage route={route} accountSignup={state.phase === 'anonymous'} publicDemo={state.publicDemo} />;
  }
  if (state.phase === 'checking' && (!route || landingSections.includes(route))) {
    return <main className="landing-loading" role="status">Opening CashRescue AI…</main>;
  }
  if (state.phase === 'legacy') return <ApiContext.Provider value={state.api}><Workspace /></ApiContext.Provider>;
  if (['authenticated', 'rechecking', 'suspended'].includes(state.phase)) return <>
    <div inert={state.phase !== 'authenticated'} aria-busy={state.phase !== 'authenticated'}><WorkspacePausedContext.Provider value={state.phase !== 'authenticated'}><ApiContext.Provider value={state.api}>
    <Workspace key={state.epoch} user={state.user} onLogout={controller.logout} sessionNotice={state.notice} />
    </ApiContext.Provider></WorkspacePausedContext.Provider></div>
    {state.phase !== 'authenticated' && <p className="workspace-session-status workspace-session-status-floating" role="status">Verifying session… Editing will resume shortly.</p>}
  </>;
  if (state.phase === 'anonymous') return <AuthPage key={state.epoch + ':' + (route === 'register' ? 'register' : 'login')} registration={route === 'register'} controller={controller}
    notice={registrationNotice || state.notice} onRegistered={() => {
      controller.cancelForm(); window.history.replaceState(null, '', '#login'); setRoute('login');
      setRegistrationNotice('Request received. Continue to sign in. For privacy, this does not confirm whether an account was created.');
    }} />;
  return <SessionScreen phase={state.phase} error={state.error}
    onRetry={state.phase === 'logout-error' || state.phase === 'remote-signout' ? controller.logout : () => controller.bootstrap()} />;
}
