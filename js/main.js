document.addEventListener('DOMContentLoaded', () => {
  const header = document.getElementById('header');
  const menuToggle = document.getElementById('menuToggle');
  const nav = document.getElementById('nav');
  const scrollTopBtn = document.getElementById('scrollTop');
  const contactForm = document.getElementById('contactForm');
  const formFeedback = document.getElementById('formFeedback');

  window.addEventListener('scroll', () => {
    header.classList.toggle('scrolled', window.scrollY > 20);
  });

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const setMenu = (isOpen) => {
    nav.classList.toggle('open', isOpen);
    menuToggle.classList.toggle('active', isOpen);
    menuToggle.setAttribute('aria-expanded', String(isOpen));
    menuToggle.setAttribute('aria-label', isOpen ? 'Fechar menu' : 'Abrir menu');
  };

  menuToggle.addEventListener('click', () => {
    setMenu(!nav.classList.contains('open'));
  });

  nav.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => setMenu(false));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('open')) setMenu(false);
  });

  const navAnchors = [...document.querySelectorAll('.nav__link, .nav__cta')];
  const sections = [...new Set(navAnchors.map((link) => document.querySelector(link.getAttribute('href'))))].filter(Boolean);
  if (sections.length && 'IntersectionObserver' in window) {
    const markCurrent = (id) => {
      navAnchors.forEach((link) => {
        const current = link.getAttribute('href') === `#${id}`;
        link.classList.toggle('is-current', current);
        if (current) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
    };
    const sectionObserver = new IntersectionObserver((entries) => {
      const hit = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (hit) markCurrent(hit.target.id);
    }, { rootMargin: '-20% 0px -55% 0px', threshold: [0.15, 0.4] });
    sections.forEach((section) => sectionObserver.observe(section));
  }

  scrollTopBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  });

  document.querySelectorAll('[data-book-service]').forEach((link) => {
    link.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('renata:book-service', { detail: link.dataset.bookService }));
    });
  });

  const mapFrame = document.querySelector('.location__map iframe');
  if (mapFrame) {
    mapFrame.addEventListener('load', () => mapFrame.classList.add('is-ready'));
  }

  fetch('/api/public/practice')
    .then((res) => (res.ok ? res.json() : null))
    .then((practice) => {
      if (!practice) return;
      const emailLink = document.getElementById('practiceEmail');
      if (emailLink && practice.email) {
        emailLink.href = `mailto:${practice.email}`;
        emailLink.textContent = practice.email;
      }
      const hoursEl = document.getElementById('practiceHours');
      if (hoursEl && practice.hours) hoursEl.textContent = practice.hours;
    })
    .catch(() => {});

  const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(email);
  const isValidPhone = (phone) => {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.startsWith('55') && digits.length >= 12 && digits.length <= 13) return true;
    return digits.length === 10 || digits.length === 11;
  };
  const setFieldError = (id, message) => {
    const input = document.getElementById(id);
    const error = document.getElementById(`${id}Error`);
    if (!input || !error) return;
    error.textContent = message || '';
    input.classList.toggle('is-invalid', Boolean(message));
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };

  contactForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    formFeedback.className = 'form-feedback';
    formFeedback.textContent = '';

    const nome = contactForm.nome.value.trim();
    const email = contactForm.email.value.trim();
    const whatsapp = contactForm.whatsapp.value.trim();
    const mensagem = contactForm.mensagem.value.trim();
    const errors = {
      nome: nome ? '' : 'Informe seu nome.',
      email: isValidEmail(email) ? '' : 'Informe um e-mail válido.',
      whatsapp: isValidPhone(whatsapp) ? '' : 'Informe um WhatsApp com DDD.',
      mensagem: mensagem ? '' : 'Escreva sua mensagem.',
    };
    Object.entries(errors).forEach(([id, message]) => setFieldError(id, message));
    const firstInvalid = Object.entries(errors).find(([, message]) => message);
    if (firstInvalid) {
      document.getElementById(firstInvalid[0]).focus();
      return;
    }

    const submitBtn = contactForm.querySelector('button[type="submit"]');
    const submitLabel = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Enviando…';
    }

    try {
      const res = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome, email, whatsapp, mensagem }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Não foi possível enviar a mensagem.');
      }
      formFeedback.textContent = data.message || 'Mensagem enviada. Retorno em até 24 horas.';
      formFeedback.classList.add('success');
      contactForm.reset();
      ['nome', 'email', 'whatsapp', 'mensagem'].forEach((id) => setFieldError(id, ''));
    } catch (err) {
      formFeedback.textContent = err.message || 'Não foi possível enviar agora. Fale pelo WhatsApp.';
      formFeedback.classList.add('error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = submitLabel;
      }
    }
  });

  const faq = document.getElementById('faq');
  const faqPanel = document.getElementById('faqPanel');
  const faqToggle = document.getElementById('faqToggle');
  const faqClose = document.getElementById('faqClose');
  const faqQuestions = document.getElementById('faqQuestions');
  const faqList = document.getElementById('faqList');
  const faqAnswer = document.getElementById('faqAnswer');
  const faqAsked = document.getElementById('faqAsked');
  const faqReply = document.getElementById('faqReply');
  const faqBack = document.getElementById('faqBack');
  const faqBook = document.getElementById('faqBook');

  if (faq && faqPanel && faqToggle && faqQuestions) {
    let lastChip = null;

    const faqBody = faq.querySelector('.faq__body');

    const showList = () => {
      faqList.hidden = false;
      faqAnswer.hidden = true;
      faqReply.innerHTML = '';
      if (faqBody) faqBody.scrollTop = 0;
    };

    const showAnswer = (article, chip) => {
      lastChip = chip;
      faqAsked.textContent = article.dataset.question || '';
      faqReply.innerHTML = article.innerHTML;
      faqList.hidden = true;
      faqAnswer.hidden = false;
      if (faqBody) faqBody.scrollTop = 0;
      faqReply.focus({ preventScroll: true });
    };

    faqPanel.querySelectorAll('.faq__sources article').forEach((article) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'faq__chip';
      chip.textContent = article.dataset.question || '';
      chip.addEventListener('click', () => showAnswer(article, chip));
      faqQuestions.appendChild(chip);
    });

    const setFaqOpen = (isOpen, restoreFocus = false) => {
      faq.classList.toggle('is-open', isOpen);
      faqToggle.setAttribute('aria-expanded', String(isOpen));
      faqToggle.setAttribute('aria-label', isOpen ? 'Fechar perguntas frequentes' : 'Abrir perguntas frequentes');
      faqPanel.inert = !isOpen;
      if (isOpen) {
        showList();
        faqQuestions.querySelector('.faq__chip')?.focus();
      } else if (restoreFocus) {
        faqToggle.focus();
      }
    };

    faqToggle.addEventListener('click', () => {
      const willOpen = !faq.classList.contains('is-open');
      setFaqOpen(willOpen, !willOpen);
    });

    faqClose.addEventListener('click', () => setFaqOpen(false, true));
    faqBack.addEventListener('click', () => {
      showList();
      (lastChip || faqQuestions.querySelector('.faq__chip'))?.focus();
    });
    faqBook.addEventListener('click', () => setFaqOpen(false));

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && faq.classList.contains('is-open')) setFaqOpen(false, true);
    });

    document.addEventListener('click', (event) => {
      if (!faq.classList.contains('is-open')) return;
      if (faq.contains(event.target)) return;
      setFaqOpen(false);
    });
  }

  /* Google reviews carousel */
  const carousel = document.querySelector('[data-reviews-carousel]');
  if (carousel) {
    const track = carousel.querySelector('[data-reviews-track]');
    const prevBtn = carousel.querySelector('[data-reviews-prev]');
    const nextBtn = carousel.querySelector('[data-reviews-next]');
    const cards = Array.from(track.children);
    let index = 0;

    const getPerView = () => {
      if (window.innerWidth <= 768) return 1;
      if (window.innerWidth <= 1024) return 2;
      if (window.innerWidth <= 1100) return 3;
      return 4;
    };

    const update = () => {
      const perView = getPerView();
      const maxIndex = Math.max(0, cards.length - perView);
      if (index > maxIndex) index = maxIndex;

      const cardWidth = cards[0].getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(track).gap) || 0;
      track.style.transform = `translateX(-${index * (cardWidth + gap)}px)`;

      prevBtn.disabled = index <= 0;
      nextBtn.disabled = index >= maxIndex;
    };

    prevBtn.addEventListener('click', () => {
      index = Math.max(0, index - 1);
      update();
    });

    nextBtn.addEventListener('click', () => {
      const perView = getPerView();
      const maxIndex = Math.max(0, cards.length - perView);
      index = Math.min(maxIndex, index + 1);
      update();
    });

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(update, 120);
    });

    update();
  }
});
