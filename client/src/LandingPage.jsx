import { useEffect } from 'react';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarDays, ChartNoAxesCombined, CircleAlert, GitBranch, ReceiptText, ScanLine } from 'lucide-react';
import dashboard from '../../docs/images/cash-flow-dashboard.png';
import mobileDashboard from '../../docs/images/mobile-dashboard.png';
import rescue from '../../docs/images/rescue-simulator.png';
import './landing.css';

export const landingSections = ['home', 'features', 'how-it-works', 'product-preview', 'introduction'];
const sections = [['features', 'Features'], ['how-it-works', 'How It Works'], ['product-preview', 'Product Preview']];
const features = [
  [CalendarDays, '30-day forecast', 'Follow daily closing balances as expected receipts arrive and planned payments fall due.'],
  [CircleAlert, 'Shortage detection', 'See the first day cash falls below zero, the deepest deficit and the bills behind it.'],
  [GitBranch, 'Rescue simulation', 'Compare which invoices to collect earlier, by how much and on which date.'],
  [ReceiptText, 'Invoice & expense ledger', 'Record partial payments, outstanding balances and upcoming expenses in rupees.'],
  [ScanLine, 'AI help, with your review', 'In a private workspace with Gemini enabled, turn invoice uploads into drafts and get plain-language guidance. Review details before saving.', 'The public demo uses template-based explanations.'],
];
const steps = [
  ['Set your starting point', 'Enter your business details, opening balance and forecast start date.'],
  ['Map the cash movements', 'Add unpaid invoices, expected collection dates and expenses.'],
  ['Locate the shortfall', 'Read the 30-day forecast and inspect the first negative closing balance.'],
  ['Compare rescue actions', 'Test an earlier collection and see how much of the shortage remains.'],
];

function Wordmark() {
  return <a className="lp-wordmark" href="#home"><span><Activity size={22} aria-hidden="true" /></span>CashRescue <b>AI</b></a>;
}

export function LandingPage({ route, accountSignup, publicDemo }) {
  const action = accountSignup ? ['Get Started', '#register'] : publicDemo ? ['Try Demo', '#overview'] : ['Open workspace', '#overview'];
  const cta = <a className="lp-action" href={action[1]}>{action[0]}<ArrowRight size={17} aria-hidden="true" /></a>;
  useEffect(() => {
    const target = document.getElementById(route || 'home');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start' });
  }, [route]);
  return <div className="landing" id="home" tabIndex={-1}>
    <a className="skip-link" href="#introduction">Skip to content</a>
    <header className="lp-header"><div className="lp-wrap lp-bar"><Wordmark />
      <nav aria-label="Product navigation">{sections.map(([id, label]) => <a key={id} href={'#' + id}>{label}</a>)}</nav>{cta}
    </div></header>
    <main>
      <section className="lp-hero" id="introduction" tabIndex={-1}><div className="lp-wrap lp-hero-grid">
        <div><p className="lp-label"><span className="lp-rule" />Cash-flow planning for small businesses</p>
          <h1>See the shortfall.<br /><em>Plan the rescue.</em></h1>
          <p className="lp-lead">See when bills will outpace receipts. Forecast your next 30 days and test which invoice collections could close the gap.</p>
          <div className="lp-actions">{cta}<a className="lp-secondary" href={accountSignup ? '#login' : '#product-preview'}>{accountSignup ? 'Sign in' : 'View product preview'}<ArrowUpRight size={16} aria-hidden="true" /></a></div>
        </div>
        <figure className="lp-report"><div className="lp-report-title"><span><ChartNoAxesCombined aria-hidden="true" size={19} /> Forecast comparison</span><small>Demo ledger</small></div>
          <div className="lp-chart"><img src={rescue} alt="Copper Kite forecast. Baseline cash falls below zero on 17 November. The early-collection scenario keeps closing cash at or above zero." /></div>
          <figcaption><span>Projected shortfall<strong>₹20,000</strong></span><ArrowRight aria-hidden="true" size={21} /><span>After simulated rescue<strong>₹0</strong></span></figcaption>
        </figure>
      </div></section>
      <div className="lp-band"><div className="lp-wrap lp-problem"><h2>A paid invoice can still arrive too late.</h2><p>Rent may be due on Tuesday and your largest customer may pay on Friday. CashRescue puts both dates on one timeline and shows what an earlier payment would change.</p></div></div>
      <section className="lp-wrap lp-section" id="features" tabIndex={-1}><p className="lp-label">Features</p><h2>From the ledger to a decision.</h2>
        <div className="lp-features">{features.map(([Icon, title, copy, note]) => <article key={title}>
          <span className="lp-feature-icon"><Icon aria-hidden="true" size={22} /></span>
          <h3>{title}</h3>
          <p>{copy}</p>
          {note && <p className="lp-feature-note">{note}</p>}
        </article>)}</div>
      </section>
      <section className="lp-workflow" id="how-it-works" tabIndex={-1}><div className="lp-wrap lp-section"><p className="lp-label">How it works</p><h2>Build your first cash-flow plan.</h2>
        <ol>{steps.map(([title, copy]) => <li key={title}><h3>{title}</h3><p>{copy}</p></li>)}</ol>
      </div></section>
      <section className="lp-wrap lp-section" id="product-preview" tabIndex={-1}><p className="lp-label">Product preview</p><h2>Inside the workspace.</h2>
        <p className="lp-description">See how Copper Kite Stationery connects a projected shortage to the invoices that could cover it. This fictional scenario illustrates 13 November–12 December 2026.</p>
        <figure className="lp-dashboard">
          <div className="lp-preview-image"><picture>
            <source media="(max-width: 600px)" srcSet={mobileDashboard} />
            <img src={dashboard} width="1440" height="960" alt="Illustrative CashRescue dashboard for fictional Copper Kite Stationery, 13 November–12 December 2026, showing the first projected shortfall of ₹20,000." loading="lazy" />
          </picture></div>
          <figcaption>
            <span>Cash flow overview · Fictional sample</span>
            <div className="lp-preview-links">
              <a href={action[1]}>Explore the workspace<ArrowUpRight size={15} aria-hidden="true" /></a>
              <a href={dashboard} target="_blank" rel="noopener noreferrer">View full-size screenshot<ArrowUpRight size={15} aria-hidden="true" /></a>
            </div>
          </figcaption>
        </figure>
      </section>
      <section className="lp-final"><div className="lp-wrap"><div><ArrowDownRight size={25} aria-hidden="true"/><h2>{publicDemo ? 'Try a rescue scenario.' : 'Open your planning workspace.'}</h2><p>{publicDemo ? 'Start with a fictional ledger. Your demo edits stay in this tab.' : 'Start with your opening balance and the invoices you expect to collect.'}</p></div>{cta}</div></section>
    </main>
    <footer className="lp-wrap lp-footer">
      <div className="lp-footer-brand"><Wordmark /><p>Cash-flow planning for small businesses · INR</p></div>
      <nav aria-label="Footer navigation">
        {sections.map(([id, label]) => <a key={id} href={'#' + id}>{label}</a>)}
        <a href="#home">Back to top ↑</a>
      </nav>
    </footer>
  </div>;
}
