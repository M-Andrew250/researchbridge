// ── SUPABASE CLIENT ──
// Loaded here (rather than a separate file) so every page that
// already includes main.js gets it for free, with no relative-path
// juggling across the site's different folder depths.
//
// The anon key below is safe to be public — it's the key Supabase
// expects embedded in frontend code; access is controlled by Row
// Level Security on the database side, not by keeping this secret.
// (The service_role key used by the Express backend lives only in
// server/.env and is never sent to the browser.)
const SUPABASE_URL = 'https://ztrokpqlinqezmnicrpi.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp0cm9rcHFsaW5xZXptbmljcnBpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwNjYzNDEsImV4cCI6MjA5ODY0MjM0MX0.Tkd234JkFGvdIQFIsj1DjLJxEj6oVyi5mJZTORbvFl0';

// ── API BASE URL ──
// Where the Express backend lives. Auto-detects local dev vs the
// deployed Render backend so the same file works in both places
// without manual edits — everything else references this one constant.
window.rbcApiBaseUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  ? 'http://localhost:4000'
  : 'https://api.researchbridgeconsulting.com';

// Slugs of the courses open for online enrolment; the rest show a
// waitlist. Fetched at most once per page. Resolves to null if the
// request fails, meaning "unknown".
let openOnlineRequest;
window.rbcOpenOnlineCourses = () => {
  openOnlineRequest ??= fetch(`${window.rbcApiBaseUrl}/api/online-courses`)
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  return openOnlineRequest;
};

// "Coming soon" notes on the course pages, removed once that course opens.
document.querySelectorAll('[data-online-soon]').forEach(async (el) => {
  const open = await window.rbcOpenOnlineCourses();
  if (open?.includes(el.dataset.onlineSoon)) el.remove();
});

// ── COURSE PRICES ──
// Fills every <… data-course-price="slug" hidden> inside `root` with the
// prices set in the admin panel. A course without one stays hidden, as
// does everything if the request fails. Fetched at most once per page.
let coursePricesRequest;
window.rbcCoursePrices = () => {
  coursePricesRequest ??= fetch(`${window.rbcApiBaseUrl}/api/course-prices`)
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
  return coursePricesRequest;
};
window.rbcFillCoursePrices = async (root = document) => {
  const spots = root.querySelectorAll('[data-course-price]');
  if (!spots.length) return;
  const prices = await window.rbcCoursePrices();

  spots.forEach((el) => {
    const { inPerson, online } = prices[el.dataset.coursePrice] || {};
    const parts = [[inPerson, 'in person'], [online, 'online']]
      .filter(([amount]) => amount)
      .map(([amount, label]) => `<span><strong>US$ ${Number(amount).toLocaleString('en-US')}</strong> ${label}</span>`);
    el.innerHTML = parts.join('');
    el.hidden = parts.length === 0;
  });
};
window.rbcFillCoursePrices();

// ── AUTH SESSION STORAGE ("Remember Me") ──
// Supabase persists the session (access + refresh token) in whatever
// storage we hand it. Default is session-only (sessionStorage, wiped
// when the browser/tab closes) so closing the tab logs you out — the
// "Remember me" checkbox on the login page is the one explicit way to
// opt into a session that survives closing the browser (localStorage).
// Any flow that never calls rbcSetRememberMe (signup, etc.) falls back
// to the safer session-only default rather than silently persisting.
const RBC_REMEMBER_KEY = 'rbc-remember-me';
const RBC_AUTH_TOKEN_KEY = 'sb-ztrokpqlinqezmnicrpi-auth-token';

function rbcPreferredStorage() {
  return localStorage.getItem(RBC_REMEMBER_KEY) === 'true' ? window.localStorage : window.sessionStorage;
}

// Called by the login page right before signing in, based on the
// "Remember me" checkbox. Also clears any leftover session from the
// other storage so a prior login's tokens can't linger and conflict.
window.rbcSetRememberMe = function (remember) {
  localStorage.setItem(RBC_REMEMBER_KEY, remember ? 'true' : 'false');
  (remember ? window.sessionStorage : window.localStorage).removeItem(RBC_AUTH_TOKEN_KEY);
};

const rbcAuthStorage = {
  getItem: (key) => rbcPreferredStorage().getItem(key),
  setItem: (key, value) => rbcPreferredStorage().setItem(key, value),
  removeItem: (key) => rbcPreferredStorage().removeItem(key),
};

window.rbcSupabaseReady = new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
  script.onload = () => {
    window.rbcSupabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { storage: rbcAuthStorage },
    });
    resolve(window.rbcSupabase);
  };
  script.onerror = () => reject(new Error('Failed to load Supabase client library.'));
  document.head.appendChild(script);
});

// ── DARK MODE TOGGLE ──
// The initial theme (read from localStorage) is already applied by a
// blocking inline script in <head>, before this file even loads, so
// there's no flash of the wrong theme. This just wires up the click.
const themeToggle = document.getElementById('themeToggle');
if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('rbc-theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('rbc-theme', 'dark');
    }
  });
}


// ── FOOTER COPYRIGHT YEAR ──
// Every footer's "&copy; <year>" uses <span id="copyrightYear">
// instead of a hardcoded year, so it never goes stale again.
document.querySelectorAll('#copyrightYear').forEach(el => {
  el.textContent = new Date().getFullYear();
});


// ── SCROLL REVEAL ──

console.log('JS file loaded successfully!');
const revealElements = document.querySelectorAll('.reveal');

const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
    }
  });
}, { threshold: 0.15 });

revealElements.forEach(el => observer.observe(el));


// ── ACCORDIONS (course modules and FAQs) ──
// The headings are plain <div>s, so they need a button's role, focus and
// Enter/Space handling to work with a keyboard or screen reader.
document.querySelectorAll('.module-header, .faq-question').forEach(header => {
  const panel = header.nextElementSibling;
  const toggle = () => {
    const isOpen = header.classList.toggle('open');
    panel.classList.toggle('open', isOpen);
    header.setAttribute('aria-expanded', String(isOpen));
  };
  header.setAttribute('role', 'button');
  header.setAttribute('tabindex', '0');
  header.setAttribute('aria-expanded', 'false');
  header.querySelector('.faq-toggle, .module-toggle')?.setAttribute('aria-hidden', 'true');
  header.addEventListener('click', toggle);
  header.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); // Space would scroll the page
    toggle();
  });
});


// ── NAVBAR HIDE ON SCROLL ──
// Slides away while scrolling down and returns on scrolling up. The CSS
// moves everything that sticks below it (see --nav-h in style.css).
const navbar = document.getElementById('navbar');
if (navbar) {
  const root = document.documentElement;
  let lastScrollY = window.scrollY;
  window.addEventListener('scroll', () => {
    // Clamped, so the bounce at the end of a page on iPhones doesn't count.
    const y = Math.min(window.scrollY, root.scrollHeight - window.innerHeight);
    if (y > 68 && Math.abs(y - lastScrollY) < 5) return; // ignore tiny jitters
    const menuOpen = navbar.querySelector('.nav-links.open, .account-dropdown.open');
    root.classList.toggle('nav-hidden', y > 68 && y > lastScrollY && !menuOpen);
    lastScrollY = y;
  }, { passive: true });
  // Reached with the keyboard while hidden.
  navbar.addEventListener('focusin', () => root.classList.remove('nav-hidden'));
}


// ── NEXT TRAINING BAR ──
// The soonest in-person training, or null. Fetched once per page.
let nextWorkshopRequest;
window.rbcNextWorkshop = () => {
  nextWorkshopRequest ??= fetch(`${window.rbcApiBaseUrl}/api/workshops/next`)
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  return nextWorkshopRequest;
};

// "5 seats left", "full", or '' when the training has no limit.
window.rbcSeatsLeft = ({ seats_left: left }) => {
  if (left == null) return '';
  return left === 0 ? 'full' : `${left} seat${left === 1 ? '' : 's'} left`;
};

// How a training is described and shared. Emails word it the same way:
// see server/src/lib/trainingInfo.js.
window.rbcTraining = (() => {
  const date = (value, options) => new Date(value).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  const longDate = (value) => date(value, { day: 'numeric', month: 'long', year: 'numeric' });
  const clock = (time) => {
    const [hours, minutes] = time.split(':').map(Number);
    return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
  };

  // "Saturday, 6 February 2027" or "6 February 2027 to 27 February 2027"
  const dates = ({ start_date: start, end_date: end }) => (end && end !== start
    ? `${longDate(start)} to ${longDate(end)}`
    : date(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  // '' while no time is set.
  const time = ({ start_time: start, end_time: end }) => {
    if (!start) return '';
    return end ? `${clock(start)} to ${clock(end)}` : clock(start);
  };
  const pageUrl = ({ id }) => `${window.location.origin}/pages/training?id=${id}`;

  return {
    dates,
    time,
    pageUrl,
    // Only with an address: a bare venue name could point anywhere.
    mapUrl: ({ venue, address }) => (address
      ? `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: `${venue}, ${address}` })}`
      : null),
    calendarUrl: ({ id }, app) => `${window.rbcApiBaseUrl}/api/workshops/${id}/calendar${app ? `?to=${app}` : ''}`,
    whatsappUrl: (training, courseName) => `https://wa.me/?text=${encodeURIComponent([
      `${courseName}: in-person training`,
      [dates(training), time(training)].filter(Boolean).join(', '),
      training.venue,
      `Fee: ${training.fee} per person`,
      pageUrl(training),
    ].join('\n'))}`,
  };
})();

// The training bar and the homepage pop-up, once closed, stay closed while
// moving between pages. A refresh or a new visit brings them back.
(() => {
  const arrival = performance.getEntriesByType('navigation')[0]?.type;
  const fromThisSite = document.referrer.startsWith(`${window.location.origin}/`);
  if (arrival === 'reload' || (arrival === 'navigate' && !fromThisSite)) {
    sessionStorage.removeItem('trainingBarClosed');
    sessionStorage.removeItem('trainingPopupSeen');
  }
})();

// Fills the sliding bar under the navbar.
(async () => {
  const bar = document.getElementById('trainingBar');
  if (!bar) return;
  const workshop = await window.rbcNextWorkshop();
  if (!workshop || sessionStorage.getItem('trainingBarClosed') === workshop.id) return;

  const courseNames = {
    excel: 'Excel', python: 'Python', stata: 'Stata', spss: 'SPSS', r: 'R',
    nvivo: 'NVivo', powerbi: 'Power BI', kobo: 'KoboToolbox',
  };
  const datePart = (options) => new Date(workshop.start_date)
    .toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });

  const item = document.createElement('a');
  item.className = 'training-bar-item';
  item.href = `/pages/enrol?${new URLSearchParams({ course: workshop.course_slug, mode: 'In-Person', workshop: workshop.id })}`;
  item.innerHTML = `
    <span class="training-bar-date"><span></span><strong></strong></span>
    <span class="training-bar-text"><strong></strong><span></span></span>
    <span class="training-bar-go">Apply <span aria-hidden="true">→</span></span>`;
  const [month, day, course, venue] = item.querySelectorAll('.training-bar-date > *, .training-bar-text > *');
  month.textContent = datePart({ month: 'short' });
  day.textContent = datePart({ day: 'numeric' });
  course.textContent = `${courseNames[workshop.course_slug] || workshop.course_slug} Training`;
  venue.textContent = ['In person', workshop.venue, window.rbcSeatsLeft(workshop)].filter(Boolean).join(' · ');

  // Enough copies to fill a wide screen twice, so the loop has no gap.
  // Only the first is announced or reached with the keyboard.
  const track = document.createElement('div');
  track.className = 'training-bar-track';
  track.append(item);
  for (let i = 1; i < 16; i += 1) {
    const copy = item.cloneNode(true);
    copy.tabIndex = -1;
    copy.setAttribute('aria-hidden', 'true');
    track.append(copy);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'training-bar-close';
  close.setAttribute('aria-label', 'Close training announcement');
  close.textContent = '✕';
  close.addEventListener('click', () => {
    sessionStorage.setItem('trainingBarClosed', workshop.id);
    bar.hidden = true;
    document.documentElement.classList.remove('has-training-bar');
  });

  bar.append(track, close);
  bar.hidden = false;
  document.documentElement.classList.add('has-training-bar');
})();


// ── SCROLL PROGRESS BAR ──
const progressBar = document.getElementById('progressBar');
if (progressBar) {
  window.addEventListener('scroll', () => {
    const scrollTop = window.scrollY;
    const docHeight = document.documentElement.scrollHeight - window.innerHeight;
    const progress = (scrollTop / docHeight) * 100;
    progressBar.style.width = progress + '%';
  }, { passive: true });
}


// ── STICKY ENROL BUTTON ──
const stickyEnrol = document.getElementById('stickyEnrol');
if (stickyEnrol) {
  window.addEventListener('scroll', () => {
    if (window.scrollY > 400) {
      stickyEnrol.classList.add('visible');
    } else {
      stickyEnrol.classList.remove('visible');
    }
  }, { passive: true });
}



// ── SCROLLSPY (section indicator pill + floating TOC sidebar) ──
// These used to be two separate scroll listeners, each re-reading
// getBoundingClientRect() for every section on every single scroll
// event — duplicated work, and enough forced layout thrashing to
// visibly jank/"shake" while scrolling course pages. Merged into one
// computation, throttled to run at most once per animation frame, and
// only calls scrollIntoView() when the active section actually
// changes (previously it fired on every tick, fighting the user's own
// scroll gesture).
const indicatorCurrent = document.getElementById('indicatorCurrent');
const indicatorLinks = document.querySelectorAll('.indicator-nav a');
const tocSidebar = document.getElementById('tocSidebar');
const tocLinks = document.querySelectorAll('.toc-link');

const sectionIds = [
  'overview', 'instructor', 'outcomes', 'applications',
  'outline', 'faq', 'pricing', 'enrol'
];

const sectionNames = {
  overview:      'Overview',
  instructor:    'Instructor',
  outcomes:      'Learning Outcomes',
  applications:  'Real Life Applications',
  outline:       'Course Outline',
  faq:           'FAQ',
  pricing:       'Pricing',
  enrol:         'Enrol Now'
};

if (indicatorCurrent || tocSidebar) {
  let lastSection = null;
  let scrollspyScheduled = false;

  const updateScrollspy = () => {
    scrollspyScheduled = false;

    let current = 'overview';
    sectionIds.forEach(id => {
      const section = document.getElementById(id);
      if (section && section.getBoundingClientRect().top <= 150) {
        current = id;
      }
    });

    if (indicatorCurrent && window.innerWidth > 768) {
      indicatorCurrent.textContent = sectionNames[current];
      indicatorLinks.forEach(link => {
        const isActive = link.getAttribute('href') === '#' + current;
        link.classList.toggle('active', isActive);
        if (isActive && current !== lastSection) {
          link.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }
      });
    }

    if (tocSidebar) {
      tocSidebar.classList.toggle('visible', window.scrollY > 500);
      tocLinks.forEach(link => {
        link.classList.toggle('active', link.getAttribute('href') === '#' + current);
      });
    }

    lastSection = current;
  };

  window.addEventListener('scroll', () => {
    if (!scrollspyScheduled) {
      scrollspyScheduled = true;
      requestAnimationFrame(updateScrollspy);
    }
  }, { passive: true });
}



// ── HERO VIDEO FADE IN ──
const heroVideo = document.getElementById('heroVideo');
if (heroVideo) {
  heroVideo.addEventListener('canplay', () => {
    heroVideo.classList.add('loaded');
  });

  // Fallback — show video after 2s even if canplay is slow
  setTimeout(() => {
    if (heroVideo) {
      heroVideo.classList.add('loaded');
    }
  }, 2000);
}




// ── SUMMARY BANNER MOBILE TOGGLE ──
if (window.innerWidth <= 768) {
  document.querySelectorAll('.summary-item').forEach(item => {
    item.addEventListener('click', () => {
      const isOpen = item.classList.contains('mobile-open');
      // Close all
      document.querySelectorAll('.summary-item').forEach(i => {
        i.classList.remove('mobile-open');
      });
      // Open clicked if it was closed
      if (!isOpen) {
        item.classList.add('mobile-open');
      }
    });
  });
}



// ── HAMBURGER MENU ──
const navHamburger = document.getElementById('navHamburger');
const navLinks = document.getElementById('navLinks');

if (navHamburger && navLinks) {
  navHamburger.addEventListener('click', () => {
    navHamburger.classList.toggle('open');
    navLinks.classList.toggle('open');
  });

  // Close menu when a real link is clicked — but not a dropdown
  // trigger, which only toggles its own submenu (see the
  // .nav-dropdown-trigger handler below) and shouldn't collapse
  // the whole panel out from under it.
  navLinks.querySelectorAll('a:not(.nav-dropdown-trigger)').forEach(link => {
    link.addEventListener('click', () => {
      navHamburger.classList.remove('open');
      navLinks.classList.remove('open');
    });
  });
}



// ── PAUSE VIDEO ON SCROLL FOR PERFORMANCE ──
if (heroVideo) {
  let scrollTimer = null;

  window.addEventListener('scroll', () => {
    if (!heroVideo.paused) {
      heroVideo.pause();
    }
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      heroVideo.play().catch(() => {});
    }, 150);
  }, { passive: true });
}



// ── HIDE FIXED BUTTONS WHILE SCROLLING ──
// Runs at every width, not just mobile — the WhatsApp button (fixed
// to the viewport) ends up sitting on top of whatever content
// scrolls underneath its corner on any screen size, not just small
// ones. .sticky-enrol only reacts to .scrolling inside a mobile media
// query in course-page.css, so this is a no-op for it on desktop.
{
  const fixedButtons = document.querySelectorAll(
    '.whatsapp-btn, .sticky-enrol'
  );
  let scrollEndTimer = null;

  window.addEventListener('scroll', () => {
    fixedButtons.forEach(btn => btn.classList.add('scrolling'));
    clearTimeout(scrollEndTimer);
    scrollEndTimer = setTimeout(() => {
      fixedButtons.forEach(btn => btn.classList.remove('scrolling'));
    }, 200);
  }, { passive: true });
}



// ── NAV DROPDOWN MOBILE TOGGLE ──
if (window.innerWidth <= 768) {
  document.querySelectorAll('.nav-dropdown-item').forEach(item => {
    const trigger = item.querySelector('.nav-dropdown-trigger');
    if (trigger) {
      trigger.addEventListener('click', (e) => {
        e.preventDefault();
        const isOpen = item.classList.contains('mobile-open');
        // Close all dropdowns
        document.querySelectorAll('.nav-dropdown-item').forEach(i => {
          i.classList.remove('mobile-open');
        });
        // Open clicked if it was closed
        if (!isOpen) {
          item.classList.add('mobile-open');
        }
      });
    }
  });
}



// ── AUTH STATE CHECK ──
// Runs on every page to update navbar, driven by the real Supabase
// Auth session rather than a localStorage flag.
async function updateAuthState() {
  const authLoggedOut = document.getElementById('authLoggedOut');
  const authLoggedIn = document.getElementById('authLoggedIn');
  const authWelcome = document.getElementById('authWelcome');
  const authLogout = document.getElementById('authLogout');
  const accountTrigger = document.getElementById('accountTrigger');

  // Mobile hamburger-menu counterparts — .nav-auth is hidden below
  // 480px with no other way to reach Login/Sign Up/Dashboard/Log Out,
  // so these mirror the same state inside the mobile #navLinks panel.
  const mobileAuthLoggedOut = document.querySelector('.nav-mobile-auth-loggedout');
  const mobileAuthLoggedIn = document.querySelector('.nav-mobile-auth-loggedin');
  const mobileLogout = document.querySelector('.nav-mobile-logout');

  if (!authLoggedOut || !authLoggedIn) return;

  const supabase = await window.rbcSupabaseReady;
  const { data: { session } } = await supabase.auth.getSession();

  const applySessionToNav = (session) => {
    if (session) {
      authLoggedOut.style.display = 'none';
      authLoggedIn.style.display = 'flex';
      if (mobileAuthLoggedOut) mobileAuthLoggedOut.style.display = 'none';
      if (mobileAuthLoggedIn) mobileAuthLoggedIn.style.display = 'flex';
      const fullName = session.user.user_metadata?.full_name || session.user.email;
      const nameParts = fullName.trim().split(/\s+/);
      const lastName = nameParts[nameParts.length - 1];
      if (authWelcome) authWelcome.textContent = 'Logged in as ' + lastName;
    } else {
      authLoggedOut.style.display = 'flex';
      authLoggedIn.style.display = 'none';
      authLoggedIn.classList.remove('open');
      if (mobileAuthLoggedOut) mobileAuthLoggedOut.style.display = 'flex';
      if (mobileAuthLoggedIn) mobileAuthLoggedIn.style.display = 'none';
    }
  };

  applySessionToNav(session);

  // Account dropdown: opens on hover (CSS, matching the Services/Courses
  // nav dropdowns) and also toggles on click for keyboard/touch users
  // who can't hover, with a click-outside to close it again.
  if (accountTrigger) {
    accountTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      authLoggedIn.classList.toggle('open');
    });
    document.addEventListener('click', (e) => {
      if (!authLoggedIn.contains(e.target)) {
        authLoggedIn.classList.remove('open');
      }
    });
  }

  // Keep the navbar in sync if auth state changes on this page
  // (e.g. token refresh, or signed out in another tab).
  supabase.auth.onAuthStateChange((event, session) => {
    applySessionToNav(session);

    // SIGNED_IN fires once for an actual new sign-in — either a
    // password login, or landing here via an email confirmation
    // link (supabase-js auto-detects the session from the URL). It
    // does NOT fire when a page load merely restores an existing
    // session, so this can't spam the welcome email on navigation.
    if (event === 'SIGNED_IN' && session) {
      fetch(`${window.rbcApiBaseUrl}/api/notifications/welcome`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      }).catch(() => {});

      // Link any in-person applications submitted as a guest (before
      // this account existed) to this account now, by matching email.
      fetch(`${window.rbcApiBaseUrl}/api/enrolments/claim`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      }).catch(() => {});
    }
  });

  // Logout — shared by the desktop account dropdown and the mobile
  // hamburger-menu counterpart, both wired to the same handler.
  const handleLogoutClick = async (e) => {
    e.preventDefault();
    if (!confirm('Are you sure you want to log out?')) return;

    // Check for incomplete online courses and send an encouragement
    // email before actually signing out — best-effort, don't let a
    // slow/failed request delay logging out. Re-fetch the session
    // here rather than reusing the one from page load, since the
    // access token may have refreshed since then.
    try {
      const { data: { session: currentSession } } = await supabase.auth.getSession();
      if (currentSession) {
        await fetch(`${window.rbcApiBaseUrl}/api/notifications/check-progress`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentSession.access_token}` },
        });
      }
    } catch (err) {}

    await supabase.auth.signOut();
    window.location.reload();
  };

  if (authLogout) authLogout.addEventListener('click', handleLogoutClick);
  if (mobileLogout) mobileLogout.addEventListener('click', handleLogoutClick);
}

updateAuthState();



// ── COOKIE NOTICE ──
// Information only: nothing optional is stored, so there is nothing to
// decline. Adding analytics would need a real accept/decline choice.
function initCookieBanner() {
  const cookieBanner = document.getElementById('cookieBanner');
  const cookieAccept = document.getElementById('cookieAccept');

  if (!cookieBanner) return;

  const cookieChoice = localStorage.getItem('rbcCookieConsent');

  if (cookieChoice) {
    // Already dismissed — hide immediately
    cookieBanner.style.display = 'none';
    return;
  }

  // Show after delay
  setTimeout(() => {
    cookieBanner.classList.add('visible');
  }, 1500);

  function dismissBanner(choice) {
    localStorage.setItem('rbcCookieConsent', choice);
    // Slide down
    cookieBanner.classList.remove('visible');
    // Remove from DOM after animation completes
    setTimeout(() => {
      cookieBanner.style.display = 'none';
    }, 500);
  }

  if (cookieAccept) {
    cookieAccept.addEventListener('click', () => {
      dismissBanner('accepted');
    });
  }
}

initCookieBanner();





// ── BACK TO TOP ──
const backToTop = document.getElementById('backToTop');

if (backToTop) {
  // Show/hide on scroll
  window.addEventListener('scroll', () => {
    if (window.scrollY > 400) {
      backToTop.classList.add('visible');
    } else {
      backToTop.classList.remove('visible');
    }
  }, { passive: true });

  // Scroll to top on click
  backToTop.addEventListener('click', () => {
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  });
}