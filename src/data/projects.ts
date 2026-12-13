import type { Project } from '../lib/projects';
import { REPO_URL } from './site';
import {
  SPOTIFY_STORY,
  MYSPEED_STORY,
  TUTTO_STORY,
  WEBSITE_STORY,
  BACHELOR_STORY,
  CARINI_STORY,
  HEARTHCOIL_STORY,
} from './project-stories';
import myspeedLogo from '../assets/projects/logos/myspeed.png';
import spotifyTrackerLogo from '../assets/projects/logos/spotifytracker.png';
import tuttoLogo from '../assets/projects/logos/tutto.png';

export const PROJECTS: readonly Project[] = [
  {
    slug: 'spotify-stats-tracker',
    name: 'SpotifyTracker',
    tagline: {
      en: 'Self-hosted Spotify history for multiple users.',
      de: 'Spotify-Hörstatistiken für mehrere Nutzer, selbst gehostet.',
    },
    description: {
      en: 'A complete rewrite with push-based listening updates, recovery of missed plays through the Spotify API, and genre and biography data from Last.fm.',
      de: 'Komplett neu entwickelt: Der Tracker kann Wiedergaben per Push erfassen, fehlende Einträge über die Spotify-API ergänzen und Genre-Infos sowie Biografien von Last.fm laden.',
    },
    contributionSummary: {
      en: 'I rewrote the tracker, its database layer and its interface for multiple users.',
      de: 'Ich habe den Tracker samt Datenbankzugriff und Oberfläche für mehrere Nutzer neu entwickelt.',
    },
    tech: ['Python', 'Flask', 'SQLite', 'JavaScript'],
    story: SPOTIFY_STORY,
    logo: spotifyTrackerLogo,
    repo: 'https://github.com/i7Gamer/SpotifyTracker',
    link: 'https://music.rzipas.win/overview',
    linkLabel: { en: 'View listening stats', de: 'Hörstatistik öffnen' },
    releases: 'https://github.com/i7Gamer/SpotifyTracker/releases',
    status: 'active',
    featured: true,
    order: 1,
  },
  {
    slug: 'tutto',
    name: 'Tutto',
    tagline: {
      en: 'Tutto with friends, on one device or online.',
      de: 'Tutto mit Freunden, an einem Gerät oder online.',
    },
    description: {
      en: 'A dice-and-card game with synchronized rooms, physical or digital dice, computer opponents and an optional strategy coach.',
      de: 'Das Würfel- und Kartenspiel mit synchronisierten Spielräumen, echten oder digitalen Würfeln, Computergegnern und optionaler Spielhilfe.',
    },
    contributionSummary: {
      en: 'I built the browser game with local play, synchronized online rooms and the Ask Otto strategy coach.',
      de: 'Ich habe das Browserspiel mit lokalem Spiel, synchronisierten Online-Spielräumen und der Spielhilfe „Ask Otto“ entwickelt.',
    },
    tech: ['TypeScript', 'React', 'Socket.IO', 'SQLite'],
    story: TUTTO_STORY,
    logo: tuttoLogo,
    repo: 'https://github.com/i7Gamer/Tutto',
    link: 'https://tutto.rzipas.win/',
    linkLabel: { en: 'Play Tutto', de: 'Tutto spielen' },
    releases: 'https://github.com/i7Gamer/Tutto/releases',
    status: 'active',
    featured: true,
    order: 3,
  },
  {
    slug: 'this-website',
    name: 'timo.rzipas.win',
    tagline: {
      en: 'This site — one URL, two languages, served from the living room.',
      de: 'Diese Seite — eine URL, zwei Sprachen, ausgeliefert aus dem Wohnzimmer.',
    },
    description: {
      en: 'Static Astro build per language behind nginx content negotiation, shipped as a Docker image by GitHub Actions and self-hosted on the homelab.',
      de: 'Für jede Sprache ein statischer Astro-Build; nginx liefert die passende Version aus. GitHub Actions erstellt das Docker-Image für den Betrieb im eigenen Homelab.',
    },
    contributionSummary: {
      en: 'I built the bilingual Astro site and its interactive terminal.',
      de: 'Ich habe die zweisprachige Astro-Website samt interaktivem Terminal entwickelt.',
    },
    tech: ['Astro', 'TypeScript', 'Docker', 'nginx'],
    repo: REPO_URL,
    story: WEBSITE_STORY,
    status: 'active',
    featured: false,
    order: 4,
  },
  {
    slug: 'myspeed',
    name: 'MySpeed',
    tagline: {
      en: 'Speed tests across internet and local-network targets.',
      de: 'Geschwindigkeitstests für Internet und Heimnetz.',
    },
    description: {
      en: 'My extended MySpeed fork adds iperf3, multi-target testing, a redesigned interface, new color themes and broader language support.',
      de: 'Mein erweiterter MySpeed-Fork bietet iperf3, Geschwindigkeitstests zu mehreren Testzielen, eine neu gestaltete Oberfläche, neue Farbschemata und zusätzliche Sprachen.',
    },
    contributionSummary: {
      en: 'I added iperf3 and configurable test targets to my fork and redesigned the statistics pages.',
      de: 'Ich habe meinen Fork um iperf3 und konfigurierbare Testziele erweitert und die Statistikseiten neu gestaltet.',
    },
    tech: ['JavaScript', 'React', 'Bun', 'SQLite'],
    story: MYSPEED_STORY,
    logo: myspeedLogo,
    repo: 'https://github.com/i7Gamer/MySpeed',
    link: 'https://myspeed.rzipas.win/',
    linkLabel: { en: 'Open MySpeed', de: 'MySpeed öffnen' },
    releases: 'https://github.com/i7Gamer/MySpeed/releases',
    status: 'active',
    fork: true,
    featured: true,
    featuredOrder: 5,
    order: 2,
  },
  {
    slug: 'bachelor-thesis',
    name: 'Bachelor thesis',
    displayName: { en: 'Bachelor thesis', de: 'Bachelorarbeit' },
    tagline: {
      en: 'Web app with a Java REST backend (FH Vorarlberg, 2018).',
      de: 'Web-App mit Java-REST-Backend (FH Vorarlberg, 2018).',
    },
    description: {
      en: 'A visual PDM editor backed by Java services for critical-path, PERT and Monte Carlo schedule analysis.',
      de: 'Ein visueller PDM-Editor mit Java-Services zur Terminplanung mit der Methode des kritischen Pfads, PERT und Monte-Carlo-Simulation.',
    },
    contributionSummary: {
      en: 'I built the browser-based diagram editor and the Java/Spring Boot REST service for schedule analysis.',
      de: 'Ich habe den browserbasierten Diagrammeditor und den REST-Service für Terminanalysen mit Java und Spring Boot entwickelt.',
    },
    tech: ['Java', 'Spring Boot', 'JavaScript', 'JointJS', 'REST'],
    story: BACHELOR_STORY,
    sources: [
      {
        href: 'https://github.com/i7Gamer/BachelorThesisWEB',
        label: { en: 'Web frontend', de: 'Web-Frontend' },
      },
      {
        href: 'https://github.com/i7Gamer/BachelorThesisREST',
        label: { en: 'REST backend', de: 'REST-Backend' },
      },
      {
        href: '/downloads/timo-rzipa-bachelor-thesis.pdf',
        label: { en: 'Bachelor thesis · PDF', de: 'Bachelorarbeit · PDF' },
      },
    ],
    status: 'archived',
    featured: false,
    order: 5,
  },
  {
    slug: 'carini-management-system',
    name: 'Carini · SharePoint',
    tagline: {
      en: 'A SharePoint intranet for quality-management documents.',
      de: 'Ein SharePoint-Intranet für Dokumente im Qualitätsmanagement.',
    },
    description: {
      en: 'A team diploma project in which I carried out most of the technical design and implementation, and wrote nearly all technical thesis sections.',
      de: 'Eine Diplomarbeit im Team: Ich übernahm den Großteil des technischen Entwurfs und der Umsetzung und verfasste nahezu alle technischen Kapitel.',
    },
    contributionSummary: {
      en: 'I handled most of the technical design and implementation, including navigation and document views.',
      de: 'Ich übernahm den Großteil des technischen Entwurfs und der Umsetzung, darunter die Navigation und die Dokumentenansichten.',
    },
    tech: ['SharePoint 2013', 'JavaScript', 'jQuery', 'HTML & CSS'],
    sources: [
      {
        href: '/downloads/carini-diploma-thesis.pdf',
        label: { en: 'Diploma thesis · PDF', de: 'Diplomarbeit · PDF' },
      },
    ],
    status: 'archived',
    featured: false,
    order: 6,
    story: CARINI_STORY,
  },
  {
    slug: 'hearthcoil',
    name: 'Hearthcoil',
    tagline: {
      en: 'A couch co-op action game in Unity.',
      de: 'Ein Couch-Koop-Actionspiel in Unity.',
    },
    description: {
      en: 'A one-to-four-player action game inspired by Gauntlet: Slayer Edition, with combat, enemy encounters and level progression.',
      de: 'Ein Actionspiel für ein bis vier Spieler, inspiriert von Gauntlet: Slayer Edition, mit Kämpfen, Gegnerbegegnungen und Levelverlauf.',
    },
    contributionSummary: {
      en: 'I work on combat, enemy encounters and level progression, and build tools to coordinate and verify coding-agent work.',
      de: 'Ich arbeite an Kämpfen, Gegnerbegegnungen und dem Levelverlauf und entwickle Werkzeuge zur Koordination und Prüfung von Coding-Agent-Arbeit.',
    },
    tech: ['Unity'],
    story: HEARTHCOIL_STORY,
    status: 'active',
    featured: false,
    order: 7,
  },
];
