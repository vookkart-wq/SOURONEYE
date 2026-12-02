import React, { useEffect, useRef, useState } from 'react';
import './LandingPage.css';

interface LandingPageProps {
  onLoginClick: () => void;
  onOpenConsole?: () => void;
  isLoggedIn?: boolean;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onLoginClick, onOpenConsole, isLoggedIn }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const eyeStageRef = useRef<HTMLDivElement>(null);
  const eyeImgWrapRef = useRef<HTMLDivElement>(null);
  const marketRef = useRef<HTMLDivElement>(null);
  const marketGridRef = useRef<HTMLDivElement>(null);
  const flagRef = useRef<HTMLDivElement>(null);
  const platformRef = useRef<HTMLElement>(null);
  const mockRef = useRef<HTMLDivElement>(null);

  // Platform active tab index: 0 = jobs, 1 = people, 2 = contact, 3 = exports
  const [activeTabIdx, setActiveTabIdx] = useState<number>(0);

  const tabsData = [
    {
      id: 'p-jobs',
      label: 'Job boards',
      title: 'Job boards: last 24 hours',
      fl: 'Freshness buckets · 24 h · 7 d · 30 d · older',
      fr: 'Full description captured',
    },
    {
      id: 'p-people',
      label: 'People',
      title: 'People: by seniority & title',
      fl: 'Filter by seniority or exact title',
      fr: 'Full profile · history · skills · education',
    },
    {
      id: 'p-contact',
      label: 'Contact',
      title: 'Contact: where available',
      fl: 'No per-contact credit limits',
      fr: 'Subject to source availability',
    },
    {
      id: 'p-exports',
      label: 'Exports',
      title: 'Exports: enriched CSV dossiers',
      fl: '29-column verified CSV export',
      fr: 'Ready for your CRM or dialer',
    },
  ];

  // 1. Reveal on scroll observer
  useEffect(() => {
    if (!containerRef.current) return;
    const elements = containerRef.current.querySelectorAll('.reveal');
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('vis');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  // 2. The Eye mousemove parallax tracking
  useEffect(() => {
    const eyeWrap = eyeImgWrapRef.current;
    const stage = eyeStageRef.current;
    const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!eyeWrap || !stage || reduce) return;

    const handleMouseMove = (e: MouseEvent) => {
      const r = stage.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = (e.clientX - cx) / (window.innerWidth / 2);
      const dy = (e.clientY - cy) / (window.innerHeight / 2);
      const clampX = Math.max(-1, Math.min(1, dx));
      const clampY = Math.max(-1, Math.min(1, dy));
      eyeWrap.style.transform = `translate3d(${clampX * 12}px, ${clampY * 12}px, 0) rotateY(${clampX * 9}deg) rotateX(${-clampY * 9}deg)`;
    };

    const handleMouseLeave = () => {
      eyeWrap.style.transform = 'translate3d(0, 0, 0) rotateY(0deg) rotateX(0deg)';
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    stage.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      stage.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, []);

  // 3. Market Grid 288 dots with live radar scan
  useEffect(() => {
    const grid = marketGridRef.current;
    const flag = flagRef.current;
    const market = marketRef.current;
    if (!grid || !flag || !market) return;

    grid.innerHTML = '';
    const cells: HTMLSpanElement[] = [];
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const dotCount = isMobile ? 128 : 288;
    for (let i = 0; i < dotCount; i++) {
      const c = document.createElement('span');
      c.className = 'm';
      c.innerHTML = '<i></i>';
      grid.appendChild(c);
      cells.push(c);
    }

    const signals: [string, string][] = [
      ['VP Engineering', '12m'],
      ['Head of Talent', '26m'],
      ['Chief People Officer', '38m'],
      ['Plant Ops Director', '51m'],
      ['VP Sales', '1 h'],
      ['Head of Data', '1 h 12'],
      ['Dir. of Recruitment', '1 h 24'],
      ['CSO Practice Lead', '1 h 39'],
    ];

    let prev = -1;
    let sIdx = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let burst = 0;
    let flagHideT: ReturnType<typeof setTimeout> | null = null;
    let dotHideT: ReturnType<typeof setTimeout> | null = null;
    let activeCell: HTMLSpanElement | null = null;

    const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const pick = () => {
      if (activeCell) activeCell.classList.remove('on');
      if (dotHideT) clearTimeout(dotHideT);
      if (flagHideT) clearTimeout(flagHideT);

      let i: number;
      do {
        i = Math.floor(Math.random() * cells.length);
      } while (i === prev);
      prev = i;

      const cell = cells[i];
      activeCell = cell;
      cell.classList.add('on');
      dotHideT = setTimeout(() => cell.classList.remove('on'), 2800);

      const s = signals[sIdx++ % signals.length];
      flag.innerHTML = `<i>●</i> New job · ${s[0]} · ${s[1]}`;

      const mr = market.getBoundingClientRect();
      const cr = cell.getBoundingClientRect();
      const fw = flag.offsetWidth || 220;
      const fh = flag.offsetHeight || 28;
      const x = cr.left - mr.left + cr.width / 2;
      const y = cr.top - mr.top;

      let left = x - 12;
      if (left + fw > mr.width - 6) left = mr.width - 6 - fw;
      if (left < 6) left = 6;
      flag.style.left = `${left}px`;
      flag.style.top = `${Math.max(6, y - fh - 8)}px`;

      const arrow = Math.min(Math.max(x - left, 10), fw - 10);
      flag.style.setProperty('--arrow-x', `${arrow}px`);
      flag.classList.add('show');
      flagHideT = setTimeout(() => flag.classList.remove('show'), 2500);
    };

    const startLoop = () => {
      if (timer) return;
      pick();
      burst = 1;
      timer = setInterval(() => {
        pick();
        burst++;
        if (burst >= 3) {
          if (timer) clearInterval(timer);
          timer = setInterval(pick, reduce ? 6000 : 3200);
        }
      }, 1100);
    };

    const stopLoop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      burst = 0;
      flag.classList.remove('show');
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            startLoop();
          } else {
            stopLoop();
          }
        });
      },
      { threshold: 0.05, rootMargin: '0px 0px -10% 0px' }
    );

    observer.observe(market);

    return () => {
      stopLoop();
      observer.disconnect();
      if (dotHideT) clearTimeout(dotHideT);
      if (flagHideT) clearTimeout(flagHideT);
    };
  }, []);

  // 4. Platform tab auto-cycling and pause on hover
  useEffect(() => {
    let tabTimer: ReturnType<typeof setInterval> | null = null;
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;
    let isMouseOver = false;
    let isInView = false;

    const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const startCycle = () => {
      if (reduce || isMouseOver || !isInView) return;
      if (tabTimer) clearInterval(tabTimer);
      tabTimer = setInterval(() => {
        setActiveTabIdx((prev) => (prev + 1) % tabsData.length);
      }, 2400);
    };

    const stopCycle = () => {
      if (tabTimer) {
        clearInterval(tabTimer);
        tabTimer = null;
      }
    };

    const mockEl = mockRef.current;
    const handleMouseEnter = () => {
      isMouseOver = true;
      stopCycle();
    };
    const handleMouseLeave = () => {
      isMouseOver = false;
      if (isInView) startCycle();
    };

    if (mockEl) {
      mockEl.addEventListener('mouseenter', handleMouseEnter);
      mockEl.addEventListener('mouseleave', handleMouseLeave);
    }

    const platformSec = platformRef.current;
    let observer: IntersectionObserver | null = null;
    if (platformSec) {
      observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((e) => {
            if (e.isIntersecting) {
              isInView = true;
              startCycle();
            } else {
              isInView = false;
              stopCycle();
            }
          });
        },
        { threshold: 0.25 }
      );
      observer.observe(platformSec);
    }

    return () => {
      stopCycle();
      if (resumeTimer) clearTimeout(resumeTimer);
      if (mockEl) {
        mockEl.removeEventListener('mouseenter', handleMouseEnter);
        mockEl.removeEventListener('mouseleave', handleMouseLeave);
      }
      if (observer) observer.disconnect();
    };
  }, [tabsData.length]);

  const currentTab = tabsData[activeTabIdx];

  return (
    <div className="sauron-landing" ref={containerRef}>
      {/* ── STICKY NAV ── */}
      <header className="nav">
        <div className="wrap nav-in">
          <a className="mark" href="#" aria-label="Souron Eye home">
            <picture>
              <source srcSet="/logo.webp" type="image/webp" />
              <img className="brand-logo" src="/logo.png" alt="Souron Eye" width="188" height="76" />
            </picture>
          </a>
          <nav className="nav-links">
            <a href="#watch">The watch</a>
            <a href="#how">How it works</a>
            <a href="#platform">The platform</a>
            <a href="#offer">Pricing</a>
            <a href="#faq">Questions</a>
          </nav>
          <div className="nav-actions">
            <button
              type="button"
              onClick={isLoggedIn && onOpenConsole ? onOpenConsole : onLoginClick}
              className="nav-cta"
              title="Access your agency talent console"
            >
              {isLoggedIn ? 'Open Console →' : 'Client Login'}
            </button>
          </div>
        </div>
      </header>

      {/* ── HERO ── */}
      <section className="hero">
        <div className="wrap hero-in">
          <div>
            <div className="eyebrow">
              <span className="mono">For Recruitment Agency Owners</span>
            </div>
            <h1 className="hero-h">Hire Your Own</h1>
            <h1 className="hero-h">All Knowing BDE.</h1>
            <p className="hero-offer">
              <span className="ribbon">
                <span className="ribbon-band">
                  <span className="rb-txt">Free for 60 days</span>
                </span>
                <span className="ribbon-fold l"></span>
                <span className="ribbon-fold r"></span>
              </span>
            </p>
            <p className="hero-sub">
              It watches your entire market 24/7. The moment a role goes live, your team gets the job spec, verified
              hiring manager contacts (Email, LinkedIn &amp; Phone), and export-ready CSV dossiers ready to act upon &amp; much more.
            </p>
            <div className="hero-cta">
              <a className="btn btn-fill" href="https://cal.com/roihike/call" target="_blank" rel="noopener noreferrer">
                Book a live demo <span className="ar">→</span>
              </a>
              <a className="btn btn-ghost" href="#offer">
                The 60-day proof-of-value
              </a>
            </div>
            <div className="hero-meta">
              <div>
                <b>~12 min</b>
                <span>Role live → in the feed</span>
              </div>
              <div>
                <b>30M+</b>
                <span>Companies on watch</span>
              </div>
              <div>
                <b>Unmetered</b>
                <span>Data Access</span>
              </div>
            </div>
          </div>

          <div>
            <div className="eye-stage" id="eyeStage" ref={eyeStageRef}>
              <div className="eye-ambient" aria-hidden="true"></div>
              <div className="eye-rings" aria-hidden="true"></div>
              <div className="eye-img-wrap" id="eyeImgWrap" ref={eyeImgWrapRef}>
                <picture>
                  <source srcSet="/eye.webp" type="image/webp" />
                  <img className="eye-img" src="/eye.png" alt="Souron Eye Radar" width="460" height="460" />
                </picture>
              </div>
            </div>
            <div className="mono" style={{ textAlign: 'center', marginTop: '20px' }}>
              Your market, under watch
            </div>
          </div>
        </div>
      </section>

      {/* ── DETECTION TICKER ── */}
      <div className="ticker" aria-hidden="true">
        <div className="ticker-track">
          <div className="ticker-grp">
            <span className="tick">09:41 <b>Nordwind Logistics</b>: VP Engineering <i>· €120-140k</i></span>
            <span className="tick">09:47 <b>Helix Biotech</b>: Head of Talent <i>· $150k</i></span>
            <span className="tick">10:03 <b>Atlas Fintech</b>: Chief People Officer <i>· £130k</i></span>
            <span className="tick">10:12 <b>Cobalt Manufacturing</b>: Ops Director <i>· €95k</i></span>
            <span className="tick">10:26 <b>Veridian Health</b>: VP Sales <i>· $140k OTE</i></span>
            <span className="tick">10:39 <b>Lumen SaaS</b>: Head of Data <i>· €110k</i></span>
            <span className="tick">10:55 <b>Meridian Capital</b>: Dir. of Recruitment <i>· £85k</i></span>
            <span className="tick">11:08 <b>Ironclad Security</b>: CSO Practice Lead <i>· $160k</i></span>
          </div>
          <div className="ticker-grp">
            <span className="tick">09:41 <b>Nordwind Logistics</b>: VP Engineering <i>· €120-140k</i></span>
            <span className="tick">09:47 <b>Helix Biotech</b>: Head of Talent <i>· $150k</i></span>
            <span className="tick">10:03 <b>Atlas Fintech</b>: Chief People Officer <i>· £130k</i></span>
            <span className="tick">10:12 <b>Cobalt Manufacturing</b>: Ops Director <i>· €95k</i></span>
            <span className="tick">10:26 <b>Veridian Health</b>: VP Sales <i>· $140k OTE</i></span>
            <span className="tick">10:39 <b>Lumen SaaS</b>: Head of Data <i>· €110k</i></span>
            <span className="tick">10:55 <b>Meridian Capital</b>: Dir. of Recruitment <i>· £85k</i></span>
            <span className="tick">11:08 <b>Ironclad Security</b>: CSO Practice Lead <i>· $160k</i></span>
          </div>
        </div>
      </div>

      {/* ── THE SHIFT ── */}
      <section className="statement">
        <div className="wrap reveal">
          <span className="mono">Go From</span>
          <p>
            <span className="q1">“Spending Hours Searching For Opportunities”</span>
            <span className="mono">To</span>
            <span className="q2">“Reaching The Right People. At The Right Time. With Verified Direct Contacts”</span>
          </p>
        </div>
      </section>

      {/* ── THE WATCH ── */}
      <section className="watch" id="watch">
        <div className="wrap">
          <div className="watch-head reveal">
            <div>
              <div className="live-badge">
                <i></i> Live radar
              </div>
              <div className="eyebrow">
                <span className="mono">First in wins</span>
              </div>
              <h2>
                A role went live <em>twelve minutes</em> ago.<br />Your BDE already knows.
              </h2>
            </div>
            <p>
              It catches the opportunity while it's fresh, hiring manager is still reachable and not inundated with dozens of other messages.
            </p>
          </div>

          <div className="market reveal" id="market" ref={marketRef}>
            <div className="mkt-head">
              <span className="mkt-t">Market scan</span>
              <span className="mkt-live">
                <i></i> sweeping
              </span>
            </div>
            <div className="scope" aria-hidden="true">
              <span className="scope-rings"></span>
              <span className="scope-cross"></span>
              <span className="scope-sweep"></span>
            </div>
            <div className="market-grid" id="marketGrid" ref={marketGridRef}></div>
            <span className="brk brk-tl" aria-hidden="true"></span>
            <span className="brk brk-tr" aria-hidden="true"></span>
            <span className="brk brk-bl" aria-hidden="true"></span>
            <span className="brk brk-br" aria-hidden="true"></span>
            <div className="flag" id="flag" ref={flagRef}></div>
          </div>

          <div className="watch-note reveal">
            <span>Career pages <b>·</b> Job boards <b>·</b> Company news <b>·</b> Hiring signals</span>
            <span>Detected within minutes</span>
          </div>
        </div>
      </section>

      {/* ── THE MECHANISM ── */}
      <section className="mech-sec" id="how">
        <div className="wrap">
          <div className="sec-head reveal">
            <div>
              <div className="eyebrow">
                <span className="mono">The mechanism</span>
              </div>
              <h2>How your market becomes booked mandates.</h2>
            </div>
          </div>
          <div className="river reveal">
            <div className="river-spine" aria-hidden="true">
              <svg viewBox="0 0 80 1000" preserveAspectRatio="none">
                <path
                  className="river-track"
                  d="M40,0 C24,60 56,120 40,180 C24,240 56,300 40,360 C24,420 56,480 40,540 C24,600 56,660 40,720 C24,780 56,840 40,900 C24,960 56,990 40,1000"
                />
                <path
                  className="river-flow"
                  d="M40,0 C24,60 56,120 40,180 C24,240 56,300 40,360 C24,420 56,480 40,540 C24,600 56,660 40,720 C24,780 56,840 40,900 C24,960 56,990 40,1000"
                />
              </svg>
            </div>
            <ol className="river-steps">
              <li className="river-step">
                <div className="num">01</div>
                <div className="body">
                  <h3>Your niche, mapped</h3>
                  <p>Tell us who you actually place: sector, size, region, the weird sub-niche. We build the list from multiple sources, deduped and clean: tens of thousands to hundreds of thousands of companies.</p>
                </div>
              </li>
              <li className="river-step">
                <div className="num">02</div>
                <div className="body">
                  <h3>Watched, constantly</h3>
                  <p>Career pages, job boards, company news, hiring signals. Checked around the clock, so nobody on your team has to be the one who remembers.</p>
                </div>
              </li>
              <li className="river-step">
                <div className="num">03</div>
                <div className="body">
                  <h3>Flagged within minutes</h3>
                  <p>It detects new job openings within minutes of being posted long before standard aggregators or competitors spot them.</p>
                </div>
              </li>
              <li className="river-step">
                <div className="num">04</div>
                <div className="body">
                  <h3>The human found</h3>
                  <p>It isolates the true Hiring Decision-Maker (the VP of Engineering, Chief Revenue Officer, or COO with actual budget authority, completely bypassing HR resume screeners).</p>
                </div>
              </li>
              <li className="river-step">
                <div className="num">05</div>
                <div className="body">
                  <h3>Multiple touch points</h3>
                  <p>It extracts personal LinkedIn profiles, verified direct-dial phone numbers and corporate emails with 98%+ deliverability, ready for immediate calls or CRM import.</p>
                </div>
              </li>
              <li className="river-step">
                <div className="num">06</div>
                <div className="body">
                  <h3>Enriched dossiers, exported clean</h3>
                  <p>Export any batch of live requisitions into a 29-column CSV pre-loaded with the Primary Hiring Manager, ranked backups, verified work emails, phone numbers, and AI match rationale.</p>
                </div>
              </li>
            </ol>
          </div>
        </div>
      </section>

      {/* ── THE PLATFORM ── */}
      <section className="platform" id="platform" ref={platformRef}>
        <div className="wrap">
          <div className="sec-head reveal" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '24px', flexWrap: 'wrap', marginBottom: '48px' }}>
            <div>
              <div className="eyebrow">
                <span className="mono">Inside the platform</span>
              </div>
              <h2>What your recruiters actually open.</h2>
            </div>
            <span className="mono">Job → Person → Contact → Export</span>
          </div>

          <div className="reveal">
            <div className="tabs" role="tablist">
              {tabsData.map((tab, idx) => (
                <button
                  key={tab.id}
                  className={`tab ${activeTabIdx === idx ? 'on' : ''}`}
                  onClick={() => setActiveTabIdx(idx)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="mock" ref={mockRef}>
              <div className="mock-top">
                <div className="chrome">
                  <i></i>
                  <i></i>
                  <i></i>
                </div>
                <span className="t" id="mockTitle">
                  {currentTab.title}
                </span>
                <span className="s">Live</span>
              </div>

              {/* Panel 0: Jobs */}
              <div className={`panel ${activeTabIdx === 0 ? 'on' : ''}`}>
                <div className="mock-row head">
                  <span>Company</span>
                  <span>Role</span>
                  <span className="hide-s">Location</span>
                  <span className="tm">Detected</span>
                </div>
                <div className="mock-row">
                  <span className="co">Nordwind Logistics</span>
                  <span className="dim">VP Engineering</span>
                  <span className="dim hide-s">Remote · EU</span>
                  <span className="tm">12 min</span>
                </div>
                <div className="mock-row">
                  <span className="co">Helix Biotech</span>
                  <span className="dim">Head of Talent Acquisition</span>
                  <span className="dim hide-s">Boston · Onsite</span>
                  <span className="tm">41 min</span>
                </div>
                <div className="mock-row">
                  <span className="co">Atlas Fintech</span>
                  <span className="dim">Chief People Officer</span>
                  <span className="dim hide-s">London · Hybrid</span>
                  <span className="tm">1 h 08</span>
                </div>
                <div className="mock-row">
                  <span className="co">Cobalt Manufacturing</span>
                  <span className="dim">Plant Operations Director</span>
                  <span className="dim hide-s">Munich · Onsite</span>
                  <span className="tm">1 h 55</span>
                </div>
              </div>

              {/* Panel 1: People */}
              <div className={`panel ${activeTabIdx === 1 ? 'on' : ''}`}>
                <div className="mock-row head">
                  <span>Name</span>
                  <span>Title</span>
                  <span className="hide-s">Tier</span>
                  <span className="tm">Profile</span>
                </div>
                <div className="mock-row">
                  <span className="co">Elena Cross</span>
                  <span className="dim">Chief People Officer</span>
                  <span className="hide-s"><span className="pill">Executive</span></span>
                  <span className="tm">Open →</span>
                </div>
                <div className="mock-row">
                  <span className="co">Marcus Vale</span>
                  <span className="dim">VP Engineering</span>
                  <span className="hide-s"><span className="pill">Executive</span></span>
                  <span className="tm">Open →</span>
                </div>
                <div className="mock-row">
                  <span className="co">Priya Raman</span>
                  <span className="dim">Head of Talent Acquisition</span>
                  <span className="hide-s"><span className="pill">Director</span></span>
                  <span className="tm">Open →</span>
                </div>
                <div className="mock-row">
                  <span className="co">Daniel Okafor</span>
                  <span className="dim">Head of Engineering</span>
                  <span className="hide-s"><span className="pill">Director</span></span>
                  <span className="tm">Open →</span>
                </div>
              </div>

              {/* Panel 2: Contact */}
              <div className={`panel ${activeTabIdx === 2 ? 'on' : ''}`}>
                <div className="mock-row head">
                  <span>Name</span>
                  <span>Email</span>
                  <span className="hide-s">Phone</span>
                  <span>Status</span>
                </div>
                <div className="mock-row">
                  <span className="co">Elena Cross</span>
                  <span className="dim">e.cross@helixbio.com</span>
                  <span className="dim hide-s">+1 617 555 ····</span>
                  <span><span className="pill sage">Verified</span></span>
                </div>
                <div className="mock-row">
                  <span className="co">Marcus Vale</span>
                  <span className="dim">m.vale@nordwind.eu</span>
                  <span className="dim hide-s">+49 30 555 ····</span>
                  <span><span className="pill sage">Verified</span></span>
                </div>
                <div className="mock-row">
                  <span className="co">Priya Raman</span>
                  <span className="dim">p.raman@atlas.io</span>
                  <span className="dim hide-s">—</span>
                  <span><span className="pill">Available</span></span>
                </div>
                <div className="mock-row">
                  <span className="co">Daniel Okafor</span>
                  <span className="dim">—</span>
                  <span className="dim hide-s">+49 89 555 ····</span>
                  <span><span className="pill">Available</span></span>
                </div>
              </div>

              {/* Panel 3: Exports */}
              <div className={`panel ${activeTabIdx === 3 ? 'on' : ''}`}>
                <div className="mock-row head">
                  <span>Export Batch</span>
                  <span>Decision-Makers</span>
                  <span className="hide-s">Verification</span>
                  <span className="tm">Format</span>
                </div>
                <div className="mock-row">
                  <span className="co">Nordwind · VP Engineering</span>
                  <span className="dim">1 Primary + 3 Backups</span>
                  <span className="hide-s"><span className="pill sage">4 Verified</span></span>
                  <span className="tm">CSV ↓</span>
                </div>
                <div className="mock-row">
                  <span className="co">Helix · Head of Talent</span>
                  <span className="dim">1 Primary + 2 Backups</span>
                  <span className="hide-s"><span className="pill sage">3 Verified</span></span>
                  <span className="tm">CSV ↓</span>
                </div>
                <div className="mock-row">
                  <span className="co">Atlas · Chief People Officer</span>
                  <span className="dim">1 Primary + 3 Backups</span>
                  <span className="hide-s"><span className="pill sage">4 Verified</span></span>
                  <span className="tm">CSV ↓</span>
                </div>
                <div className="mock-row">
                  <span className="co">Cobalt · Ops Director</span>
                  <span className="dim">1 Primary + 2 Backups</span>
                  <span className="hide-s"><span className="pill">Enriched</span></span>
                  <span className="tm">CSV ↓</span>
                </div>
              </div>

              <div className="mock-foot">
                <span>{currentTab.fl}</span>
                <span>{currentTab.fr}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── THE OFFER ── */}
      <section className="offer-sec" id="offer">
        <div className="wrap">
          <div className="sec-head reveal">
            <div>
              <div className="eyebrow">
                <span className="mono">The offer</span>
              </div>
              <h2>First Try → Second Try → Then Decide.</h2>
            </div>
            <span className="mono">Three steps · stop any time</span>
          </div>
          <p className="reveal" style={{ color: 'var(--ink2)', marginTop: '16px' }}>
            First try a live client system. Then try your own for 60 days. Then decide if you want to keep it or not.
          </p>

          <div className="opath reveal">
            <div className="ostep">
              <div className="ohead">Step 1 - Free: Live Test</div>
              <p>We will not ask you to believe vague promises or marketing decks. First we get on a private one-on-one call. I will share my screen and show you the exact, operating infrastructure we custom-built for an active search firm.</p>
              <p>You will watch our telemetry identify hiring signals, isolate the budget-holding executive, and pull verified direct emails, phone numbers, and LinkedIn profiles in seconds.</p>
            </div>
            <div className="ostep">
              <div className="ohead">Step 2 - 60 Days: No Limit Trial</div>
              <p>If you like what you see live and say, "Build this for my agency," our team goes to work.</p>
              <p>We charge a $1,000 commitment fee (refundable) to begin provisioning your dedicated surveillance cluster, mapping your industry taxonomy, and connecting it to your dashboard.</p>
              <p>From there you get 60 days of unlimited use with no credit limits or any restriction.</p>
            </div>
          </div>

          <p className="ofork-label reveal">At the end of your 60-day run, one of three things happens</p>
          <div className="ofork-arrow reveal" aria-hidden="true">↓</div>
          <div className="ofork reveal">
            <div className="ocard">
              <div className="ohead">1: You Win, Then Walk</div>
              <p>You love the system we've built for you - and even close one, two or more high-fee placements during the run, but for some reason you decide not to continue.</p>
              <p><b>That is completely fine.</b></p>
              <p>You keep every hiring-manager lead, every email, number, your entire market list, and every dollar of placement fees you collected.</p>
              <p>We say best of luck to each other and go our separate ways.</p>
            </div>
            <div className="ocard keep">
              <div className="ohead">2: You Keep It Running</div>
              <p>You see how effortless it is to beat every other recruiter in your market to high-paying client mandates, and you ask to keep the infrastructure running.</p>
              <p>In that case we get into a formal agreement. Our fee after your 60-day free run is <b>$18k-$60k/Year</b> depending upon market size and surveillance depth. Your exact price is quoted upfront so there is no surprise later.</p>
            </div>
            <div className="ocard">
              <div className="ohead">3: You Got Zero Value</div>
              <p>In the unlikely and unprecedented event that you ran the system properly for 60 days and it produced nothing of value, <b>we even refund your commitment fee in full.</b></p>
              <p>The build days, the round-the-clock watching, the database build, enrichment, verification, and mobile finding. All of that cost stays on us.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ── QUESTIONS ── */}
      <section className="faq-sec" id="faq">
        <div className="wrap">
          <div className="sec-head reveal">
            <div>
              <div className="eyebrow">
                <span className="mono">Questions</span>
              </div>
              <h2>Straight answers.</h2>
            </div>
            <span className="mono">No small print</span>
          </div>

          <div className="faq reveal">
            <details>
              <summary>Does it find candidates for my roles?</summary>
              <div className="ans">
                <p>No, and that's deliberate. Souron Eye is built for the business-development side of recruiting. Finding new client companies, not placing candidates.</p>
                <p>Specifically, it identifies companies in your niche that just started hiring, maps the exact decision-maker behind each role, and hands you verified ways to reach them while the timing is hot. Think of it this way: it feeds your agency with live new-client opportunities. Once you win the mandate, you fill the role exactly the way you already do, with your existing tools, network, and skill.</p>
                <p>If your main problem is winning new clients, this is built for you. If your main problem is sourcing candidates or managing applicant tracking, it isn't.</p>
              </div>
            </details>
            <details>
              <summary>What does it actually do every day?</summary>
              <div className="ans">
                <p>It runs the entire research layer behind winning clients: continuously and automatically. Every day it watches every company in your niche, and when a role goes live it lands in your feed with the full spec, the AI-ranked hiring manager behind it, verified email and direct dial, and one-click CSV export.</p>
                <p>No morning research shift. No spreadsheets. No tab-heavy career-page crawling. Your team opens the laptop and works yesterday's live opportunities: who is hiring, who owns the budget, and how to reach them first. The intelligence runs automatically. Your recruiters focus on the conversations.</p>
              </div>
            </details>
            <details>
              <summary>What is a hiring signal, and why does timing matter?</summary>
              <div className="ans">
                <p>A hiring signal is any detectable event showing a company is about to need external recruiting help, which makes them a strong potential client. The obvious one is a fresh role posting in your niche. The earlier ones are quieter: a Series A raise, a new VP joining, twelve engineering posts appearing in a month, an office opening in a new city. Any of those means budget exists and someone is under pressure to hire.</p>
                <p>The agency that reaches that hiring manager on day one, while they're still arranging interviews and haven't been pitched by six competitors, wins a completely different conversation than the one arriving in week three. Souron Eye exists to put you in the day-one seat, every day.</p>
              </div>
            </details>
            <details>
              <summary>How is this different from Apollo, Clay or ZoomInfo?</summary>
              <div className="ans">
                <p>Those solve one part of the problem and leave the rest to you. Apollo is a contact database. It tells you who exists, not who started hiring yesterday. Clay is a powerful workflow kit, but you build and maintain the workflow yourself, every day. Sequencers send your messages, but they assume you've already decided who gets them and why.</p>
                <p>Souron Eye is the layer those tools skip: it finds the signal (who started hiring), ranks the decision-makers (with AI match rationale), enriches the contact (verified email and direct dial), and keeps the feed coming, built for your niche in 48 hours, running 24/7. Most owners who take it don't replace their stack; they replace hours of daily manual research their team wasn't doing anyway.</p>
              </div>
            </details>
            <details>
              <summary>What tools does it replace?</summary>
              <div className="ans">
                <p>The fragmented manual layer most agencies stitch together: someone checking career pages between candidates, a spreadsheet of target companies going stale, two or three enrichment tools chained to find one mobile number, forty tabs open every Monday.</p>
                <p>It doesn't replace your CRM, your dialer, or your candidate tools. It replaces the repetitive groundwork that comes before every good business-development conversation, so the hours your team never had for BD stop being the bottleneck.</p>
              </div>
            </details>
            <details>
              <summary>Will my recruiters actually use it?</summary>
              <div className="ans">
                <p>It meets them where the work already is: one feed of yesterday's live roles, the hiring manager, the verified email and phone number, ready when they open the laptop—no credits to ration, no spreadsheets to maintain.</p>
                <p>That said, the tool can't make the call for them. Teams that win treat the feed like a desk habit: open it in the morning, work what's live, follow up what replied. If nobody on your team will pick up the phone at all, no system fixes that, and we'd rather tell you now than after you've paid the deposit.</p>
              </div>
            </details>
            <details>
              <summary>Who wins on it, and who shouldn't buy it?</summary>
              <div className="ans">
                <p>Three things separate owners who win from those who don't: a clearly defined niche (sector, size, region, the tighter the better), someone on the team who will consistently reach out and follow up, and a willingness to refine the message as replies come in. The radar handles the intelligence; your side handles the discipline.</p>
                <p>Don't buy it if nobody will actually contact the hiring managers we surface, if your real problem is sourcing candidates rather than winning clients, or if you only prospect once in a blue moon: a continuously running watch is wasted on an occasional motion.</p>
              </div>
            </details>
            <details>
              <summary>How fast is a new role detected?</summary>
              <div className="ans">Within roughly sixty minutes of posting, subject to the availability and accessibility of the source. The hiring manager is still arranging interviews; your recruiter isn't reading about it a week later.</div>
            </details>
            <details>
              <summary>Is this another credit-burning data tool?</summary>
              <div className="ans">There's no per-contact credit model. Contact data is designed for scale, subject to the underlying sources and their usage terms. The old “five tools, one mobile number” routine goes away.</div>
            </details>
            <details>
              <summary>Is my niche and territory exclusive?</summary>
              <div className="ans">Yes: one system per niche and territory. Each market costs us dedicated infrastructure to watch around the clock, so once your patch is locked, nobody else in it can claim it. That's part of what the $1,000 commitment holds.</div>
            </details>
            <details>
              <summary>What happens after the 60 days?</summary>
              <div className="ans">
                <p>One of three things. If you closed placements but don't want to continue, you walk, keeping every lead, every number, your entire market list, and every dollar of fees, owing nothing further.</p>
                <p>If you want to keep the radar humming 24/7, it runs $18k–$60k a year, quoted upfront from your market size; most owners cover that with a single placement.</p>
                <p>And in the unlikely event you ran it properly and it produced zero value, the $1,000 comes back in full. The build days, the watching, the database work, that cost stays on us either way.</p>
              </div>
            </details>
            <details>
              <summary>Can it fit the CRM we already use?</summary>
              <div className="ans">Yes. Export any opportunity with its company, job spec, ranked hiring managers, verified emails, and phone numbers as a structured CSV straight into your CRM or dialer. No copy-paste marathons.</div>
            </details>
          </div>
        </div>
      </section>

      {/* ── FINALE ── */}
      <section className="finale" id="finale">
        <div className="wrap reveal">
          <div className="eyebrow">
            <span className="mono">First try · Second try · Then decide</span>
          </div>
          <h2>
            See your market moving: <em>live, on the call.</em>
          </h2>
          <div className="hero-cta">
            <a className="btn btn-fill" href="https://cal.com/roihike/call" target="_blank" rel="noopener noreferrer">
              Book the live test <span className="ar">→</span>
            </a>
            <a className="btn btn-ghost" href="#offer">
              Re-read the offer
            </a>
          </div>
        </div>
      </section>

      {/* ── FOOTER ── */}
      <footer>
        <div className="wrap foot-in">
          <div className="foot-brand">
            <picture>
              <source srcSet="/logo.webp" type="image/webp" />
              <img src="/logo.png" alt="Souron Eye" width="84" height="34" loading="lazy" />
            </picture>
            <span>© {new Date().getFullYear()} Souron Eye · Recruitment intelligence</span>
          </div>
          <nav>
            <a href="#watch">The watch</a>
            <a href="#how">How it works</a>
            <a href="#platform">Platform</a>
            <a href="#offer">Pricing</a>
            <a href="mailto:hello@sauroneye.com">hello@sauroneye.com</a>
          </nav>
        </div>
      </footer>
    </div>
  );
};
