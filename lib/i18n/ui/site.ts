// Namespace `site.*` — Landingpage (app/[lang]/(site)).
//
// DE = Quellsprache (verbatim aus dem bisherigen Marketing-Code), EN/FR neu
// übersetzt gegen specs/i18n-glossary.md (Register: du/you/tu). Marketing-
// Wortspiele („Nokia 6110 unter den Social Networks", „Schnake") sind
// transkreiert, nicht wörtlich übersetzt (specs/i18n.md E4).
//
// Keys folgen dem Schema aus specs/i18n-keys.md (dot.case, Namespace = 1. Segment).
// Interpolation über den {name}-Helper (lib/i18n/format.ts) — hier nur {version}.
//
// Compile-time-Parität: `satisfies Record<Locale, Record<SiteKey, string>>` —
// fehlt ein Key in einer Locale, schlägt tsc fehl.

import type { Locale } from '../locale';

export const SITE_KEYS = [
  // — Navigation (TabNav) —
  'site.nav.messenger',
  'site.nav.server',
  'site.nav.a11y',
  // — Home: Meta/SEO —
  'site.home.meta_title',
  'site.home.meta_description',
  'site.home.meta_keywords',
  'site.home.og_image_alt',
  // — Home: Hero —
  'site.home.hero_subtitle',
  'site.home.hero_snake',
  'site.home.appstore_a11y',
  'site.home.appstore_badge_alt',
  'site.home.version_note',
  // — Home: Bento-Inhalt —
  'site.home.why_overline',
  'site.home.section_title',
  'site.home.enc_title',
  'site.home.enc_text',
  'site.home.enc_item_1',
  'site.home.enc_item_2',
  'site.home.enc_item_3',
  'site.home.easy_title',
  'site.home.easy_text',
  'site.home.fast_title',
  'site.home.fast_text',
  'site.home.games_title',
  'site.home.games_text',
  'site.home.free_title',
  'site.home.free_text',
  // — Home: Geräte-Mock (Demo-Chat) —
  'site.home.demo_status',
  'site.home.demo_day',
  'site.home.demo_msg_1',
  'site.home.demo_msg_2',
  'site.home.demo_msg_3',
  'site.home.demo_msg_4',
  // — Server: Meta/SEO —
  'site.server.meta_title',
  'site.server.meta_description',
  'site.server.meta_keywords',
  'site.server.og_image_alt',
  // — Server: Inhalt —
  'site.server.hero_subtitle',
  'site.server.plan_name',
  'site.server.plan_price',
  'site.server.plan_price_unit',
  'site.server.plan_item_1',
  'site.server.plan_item_2',
  'site.server.plan_item_3',
  'site.server.plan_item_4',
  'site.server.plan_cta',
  'site.server.install_lead_strong',
  'site.server.install_lead_rest',
  'site.server.video_lead_strong',
  'site.server.video_lead_rest',
  'site.server.note_strong',
  'site.server.note_rest',
  // — Android-Download-Button —
  'site.download.android_small',
  'site.download.android_cta',
  'site.download.dialog_a11y',
  'site.download.guide_title',
  'site.download.step_1',
  'site.download.step_2_prefix',
  'site.download.step_2_suffix',
  'site.download.step_3',
  'site.download.step_4',
  // — Copy-Command —
  'site.copy.a11y',
  'site.copy.copied',
  // — Footer —
  'site.footer.tagline',
  'site.footer.contact_heading',
  'site.footer.contact_prefix',
  'site.footer.contact_suffix',
  'site.footer.legal_heading',
  'site.footer.link_privacy',
  'site.footer.link_terms',
  'site.footer.link_imprint',
  'site.footer.link_status',
  'site.footer.copyright',
  'site.footer.disclaimer',
  'site.footer.language_label',
  // — Structured Data (JSON-LD, in Suchergebnissen sichtbar) —
  'site.jsonld.org_description',
  'site.jsonld.website_description',
  'site.jsonld.app_description',
  'site.jsonld.feature_1',
  'site.jsonld.feature_2',
  'site.jsonld.feature_3',
  'site.jsonld.feature_4',
  'site.jsonld.feature_5',
  'site.jsonld.faq_q1',
  'site.jsonld.faq_a1',
  'site.jsonld.faq_q2',
  'site.jsonld.faq_a2',
  'site.jsonld.faq_q3',
  'site.jsonld.faq_a3',
  'site.jsonld.faq_q4',
  'site.jsonld.faq_a4',
] as const;

export type SiteKey = (typeof SITE_KEYS)[number];

export const siteMessages = {
  de: {
    'site.nav.messenger': 'Privater Messenger',
    'site.nav.server': 'Schnack Server',
    'site.nav.a11y': 'Bereiche',

    'site.home.meta_title': 'Schnack | Der private, verschlüsselte Messenger',
    'site.home.meta_description':
      'Schnack ist ein Ende-zu-Ende-verschlüsselter Messenger — kein Tracking, keine Werbung, kein Datenhandel. Super einfach, robust, sicher und komplett kostenlos. Für iOS und Android.',
    'site.home.meta_keywords':
      'messenger, ende-zu-ende, verschlüsselt, e2e, privat, sicher, chat, ios, android, kostenlos, open source, datenschutz',
    'site.home.og_image_alt': 'Schnack — Der private, verschlüsselte Messenger',

    'site.home.hero_subtitle':
      'Das Nokia 6110 unter den Social Networks — grundsolide, ehrlich, ohne Datenhunger. Ende-zu-Ende-verschlüsselt, super einfach und komplett kostenlos.',
    'site.home.hero_snake': 'Und mit Schnake.',
    'site.home.appstore_a11y': 'Schnack im App Store laden',
    'site.home.appstore_badge_alt': 'Im App Store laden',
    'site.home.version_note': 'iOS im App Store · Android {version} · ~42 MB',

    'site.home.why_overline': 'Warum Schnack',
    'site.home.section_title': 'Privatsphäre, die sich gut anfühlt.',
    'site.home.enc_title': 'Voll verschlüsselt',
    'site.home.enc_text':
      'Jede Nachricht, jedes Foto, jede Datei ist Ende-zu-Ende verschlüsselt — niemand außer euch liest mit.',
    'site.home.enc_item_1': 'Nachrichten, Medien & Dateien',
    'site.home.enc_item_2': 'Server-blind — auch wir sehen nichts',
    'site.home.enc_item_3': 'Schlüssel bleiben auf deinem Gerät',
    'site.home.easy_title': 'Bewusst entschleunigt',
    'site.home.easy_text':
      'Kein Feed, keine Kanäle, kein „Entdecken", kein sozialer Druck — nur die Menschen, die du wirklich kennst.',
    'site.home.fast_title': 'Robust & schnell',
    'site.home.fast_text':
      'Zuverlässig und in Echtzeit. Native Apps für iOS und Android.',
    'site.home.games_title': 'Spielen in Echtzeit',
    'site.home.games_text':
      'Fordere deine Kontakte direkt im Chat heraus — Backgammon, Othello & mehr, live und in Echtzeit.',
    'site.home.free_title': 'Offen & kostenlos',
    'site.home.free_text':
      'Kein Tracking, keine Werbung, kein Datenhandel. Komplett gratis — und der Server ist quelloffen, hoste Schnack auf Wunsch auf deiner eigenen Instanz.',

    'site.home.demo_status': 'Online',
    'site.home.demo_day': 'Heute',
    'site.home.demo_msg_1': 'Hast schon das neue Schnack?',
    'site.home.demo_msg_2': 'Klar – ist jetzt alles verschlüsselt!',
    'site.home.demo_msg_3': 'Wow.. und das ist umsonst!?',
    'site.home.demo_msg_4': 'Jep, mit gratis Spielen!',

    'site.server.meta_title': 'Schnack Server | Open Source & selbst hosten',
    'site.server.meta_description':
      'Schnack ist quelloffen: betreibe deinen eigenen, privaten Messenger-Server mit voller Datenhoheit.',
    'site.server.meta_keywords':
      'messenger server, self-hosting, open source, ende-zu-ende verschlüsselt, selbst hosten, docker, datenhoheit, elv2',
    'site.server.og_image_alt': 'Schnack Server — Open Source & selbst hosten',

    'site.server.hero_subtitle':
      'Schnack ist quelloffen. Betreibe deinen eigenen, privaten Messenger-Server — volle Kontrolle, volle Datenhoheit.',
    'site.server.plan_name': 'Open Source',
    'site.server.plan_price': 'Kostenlos',
    'site.server.plan_price_unit': 'selbst gehostet',
    'site.server.plan_item_1': 'Voller Funktionsumfang',
    'site.server.plan_item_2': 'Auf deiner eigenen Infrastruktur',
    'site.server.plan_item_3': 'Volle Datenhoheit',
    'site.server.plan_item_4': 'Ende-zu-Ende-verschlüsselt',
    'site.server.plan_cta': 'Zum Quellcode',
    'site.server.install_lead_strong': 'In Minuten selbst hosten',
    'site.server.install_lead_rest':
      ' — ein Befehl, lokal oder auf deinem Server (automatisches HTTPS). Fragt das Nötige ab, generiert alle Secrets, startet alles.',
    'site.server.video_lead_strong': 'So sieht das aus',
    'site.server.video_lead_rest': ' — die komplette Installation in zwei Minuten:',
    'site.server.note_strong': 'Gut zu wissen:',
    'site.server.note_rest':
      ' Push-Benachrichtigungen brauchen einen eigenen App-Build mit eigenen Apple-/Google-Schlüsseln. Mit der offiziellen App kann dein selbst gehosteter Server keine Push-Nachrichten senden — Nachrichten kommen an, solange die App verbunden ist. Text-Chat läuft voll; für Foto-/Datei-Versand brauchst du einen S3-kompatiblen Speicher.',

    'site.download.android_small': 'Android',
    'site.download.android_cta': 'APK herunterladen',
    'site.download.dialog_a11y': 'Installation auf Android',
    'site.download.guide_title': 'So installierst du Schnack',
    'site.download.step_1': 'Download abwarten — ggf. „Trotzdem herunterladen" bestätigen.',
    'site.download.step_2_prefix': 'Geladene ',
    'site.download.step_2_suffix': '-Datei antippen (Benachrichtigung oder Downloads).',
    'site.download.step_3':
      'Falls gefragt: Installation „aus unbekannten Quellen" für deinen Browser erlauben.',
    'site.download.step_4': 'Installieren bestätigen — fertig.',

    'site.copy.a11y': 'Befehl kopieren',
    'site.copy.copied': 'Kopiert',

    'site.footer.tagline': 'Der private, Ende-zu-Ende verschlüsselte Messenger.',
    'site.footer.contact_heading': 'Kontakt',
    'site.footer.contact_prefix':
      'Für Fragen zur App besuche bitte den App Store oder ',
    'site.footer.contact_suffix': '.',
    'site.footer.legal_heading': 'Rechtliches',
    'site.footer.link_privacy': 'Datenschutz',
    'site.footer.link_terms': 'Nutzungsbedingungen',
    'site.footer.link_imprint': 'Impressum',
    'site.footer.link_status': 'Server-Status',
    'site.footer.copyright': '© 2026 Robware • Alle Rechte vorbehalten',
    'site.footer.disclaimer':
      'Schnack ist ein Ende-zu-Ende-verschlüsselter Messenger. Inhalte werden ausschließlich verschlüsselt übertragen und gespeichert.',
    'site.footer.language_label': 'Sprache',

    'site.jsonld.org_description':
      'Schnack ist ein privater, Ende-zu-Ende-verschlüsselter Messenger für iOS und Android.',
    'site.jsonld.website_description': 'Der private, Ende-zu-Ende-verschlüsselte Messenger.',
    'site.jsonld.app_description':
      'Privater, Ende-zu-Ende-verschlüsselter Messenger. Super einfach, robust, sicher — und komplett kostenlos.',
    'site.jsonld.feature_1': 'Ende-zu-Ende-Verschlüsselung',
    'site.jsonld.feature_2': 'Einfache, aufgeräumte Oberfläche',
    'site.jsonld.feature_3': 'Echtzeit-Nachrichten auf iOS und Android',
    'site.jsonld.feature_4': 'Multiplayer-Spiele mit Kontakten (Backgammon, Othello)',
    'site.jsonld.feature_5': 'Quelloffener Server, optional selbst hostbar',
    'site.jsonld.faq_q1': 'Was ist Schnack?',
    'site.jsonld.faq_a1':
      'Schnack ist ein privater, Ende-zu-Ende-verschlüsselter Messenger für iOS und Android. Nachrichten, Medien und Dateien werden ausschließlich verschlüsselt übertragen und gespeichert.',
    'site.jsonld.faq_q2': 'Ist Schnack kostenlos?',
    'site.jsonld.faq_a2': 'Ja. Die Apps sind komplett kostenlos und werbefrei.',
    'site.jsonld.faq_q3': 'Kann der Server meine Nachrichten lesen?',
    'site.jsonld.faq_a3':
      'Nein. Alle Inhalte sind Ende-zu-Ende verschlüsselt. Der Server speichert ausschließlich Chiffretext und kann keine Klartexte einsehen.',
    'site.jsonld.faq_q4': 'Kann ich Schnack selbst hosten?',
    'site.jsonld.faq_a4':
      'Ja. Der Schnack-Server ist quelloffen und kann auf der eigenen Infrastruktur betrieben werden.',
  },
  en: {
    'site.nav.messenger': 'Private messenger',
    'site.nav.server': 'Schnack Server',
    'site.nav.a11y': 'Sections',

    'site.home.meta_title': 'Schnack | The private, encrypted messenger',
    'site.home.meta_description':
      'Schnack is an end-to-end encrypted messenger — no tracking, no ads, no data trading. Dead simple, robust, secure and completely free. For iOS and Android.',
    'site.home.meta_keywords':
      'messenger, end-to-end, encrypted, e2e, private, secure, chat, ios, android, free, open source, privacy',
    'site.home.og_image_alt': 'Schnack — The private, encrypted messenger',

    'site.home.hero_subtitle':
      "The Nokia 6110 of social networks — rock-solid, honest, no appetite for your data. End-to-end encrypted, dead simple and completely free.",
    'site.home.hero_snake': 'And with Schnake.',
    'site.home.appstore_a11y': 'Get Schnack on the App Store',
    'site.home.appstore_badge_alt': 'Download on the App Store',
    'site.home.version_note': 'iOS on the App Store · Android {version} · ~42 MB',

    'site.home.why_overline': 'Why Schnack',
    'site.home.section_title': 'Privacy that feels good.',
    'site.home.enc_title': 'Fully encrypted',
    'site.home.enc_text':
      "Every message, every photo, every file is end-to-end encrypted — no one but you can read along.",
    'site.home.enc_item_1': 'Messages, media & files',
    'site.home.enc_item_2': "Server-blind — we can't see anything either",
    'site.home.enc_item_3': 'Keys stay on your device',
    'site.home.easy_title': 'Deliberately calm',
    'site.home.easy_text':
      "No feed, no channels, no 'Explore', no social pressure — just the people you actually know.",
    'site.home.fast_title': 'Robust & fast',
    'site.home.fast_text': 'Reliable and real-time. Native apps for iOS and Android.',
    'site.home.games_title': 'Play in real time',
    'site.home.games_text':
      'Challenge your contacts right in the chat — Backgammon, Othello & more, live and in real time.',
    'site.home.free_title': 'Open & free',
    'site.home.free_text':
      'No tracking, no ads, no data trading. Completely free — and the server is open source, host Schnack on your own instance if you like.',

    'site.home.demo_status': 'Online',
    'site.home.demo_day': 'Today',
    'site.home.demo_msg_1': 'Got the new Schnack yet?',
    'site.home.demo_msg_2': "Sure – it's all encrypted now!",
    'site.home.demo_msg_3': "Wow.. and it's free!?",
    'site.home.demo_msg_4': 'Yep, with free games!',

    'site.server.meta_title': 'Schnack Server | Open source & self-hosted',
    'site.server.meta_description':
      'Schnack is open source: run your own private messenger server with full data sovereignty.',
    'site.server.meta_keywords':
      'messenger server, self-hosting, open source, end-to-end encrypted, self-host, docker, data sovereignty, elv2',
    'site.server.og_image_alt': 'Schnack Server — Open source & self-hosted',

    'site.server.hero_subtitle':
      'Schnack is open source. Run your own private messenger server — full control, full data sovereignty.',
    'site.server.plan_name': 'Open Source',
    'site.server.plan_price': 'Free',
    'site.server.plan_price_unit': 'self-hosted',
    'site.server.plan_item_1': 'Full feature set',
    'site.server.plan_item_2': 'On your own infrastructure',
    'site.server.plan_item_3': 'Full data sovereignty',
    'site.server.plan_item_4': 'End-to-end encrypted',
    'site.server.plan_cta': 'View source',
    'site.server.install_lead_strong': 'Self-host in minutes',
    'site.server.install_lead_rest':
      " — one command, locally or on your server (automatic HTTPS). It asks for what's needed, generates all secrets, starts everything.",
    'site.server.video_lead_strong': "Here's how it looks",
    'site.server.video_lead_rest': ' — the full installation in two minutes:',
    'site.server.note_strong': 'Good to know:',
    'site.server.note_rest':
      " Push notifications require a dedicated app build with your own Apple/Google keys. With the official app, your self-hosted server can't send push notifications — messages arrive as long as the app is connected. Text chat works fully; for sending photos/files you need S3-compatible storage.",

    'site.download.android_small': 'Android',
    'site.download.android_cta': 'Download APK',
    'site.download.dialog_a11y': 'Installing on Android',
    'site.download.guide_title': 'How to install Schnack',
    'site.download.step_1': "Wait for the download — confirm 'Download anyway' if asked.",
    'site.download.step_2_prefix': 'Tap the downloaded ',
    'site.download.step_2_suffix': ' file (from the notification or Downloads).',
    'site.download.step_3':
      "If asked: allow installing 'from unknown sources' for your browser.",
    'site.download.step_4': 'Confirm the install — done.',

    'site.copy.a11y': 'Copy command',
    'site.copy.copied': 'Copied',

    'site.footer.tagline': 'The private, end-to-end encrypted messenger.',
    'site.footer.contact_heading': 'Contact',
    'site.footer.contact_prefix':
      'For questions about the app, please visit the App Store or ',
    'site.footer.contact_suffix': '.',
    'site.footer.legal_heading': 'Legal',
    'site.footer.link_privacy': 'Privacy',
    'site.footer.link_terms': 'Terms of Service',
    'site.footer.link_imprint': 'Legal Notice',
    'site.footer.link_status': 'Server status',
    'site.footer.copyright': '© 2026 Robware • All rights reserved',
    'site.footer.disclaimer':
      'Schnack is an end-to-end encrypted messenger. Content is transmitted and stored exclusively in encrypted form.',
    'site.footer.language_label': 'Language',

    'site.jsonld.org_description':
      'Schnack is a private, end-to-end encrypted messenger for iOS and Android.',
    'site.jsonld.website_description': 'The private, end-to-end encrypted messenger.',
    'site.jsonld.app_description':
      'Private, end-to-end encrypted messenger. Dead simple, robust, secure — and completely free.',
    'site.jsonld.feature_1': 'End-to-end encryption',
    'site.jsonld.feature_2': 'Simple, clean interface',
    'site.jsonld.feature_3': 'Real-time messaging on iOS and Android',
    'site.jsonld.feature_4': 'Multiplayer games with contacts (Backgammon, Othello)',
    'site.jsonld.feature_5': 'Open source server, optionally self-hostable',
    'site.jsonld.faq_q1': 'What is Schnack?',
    'site.jsonld.faq_a1':
      'Schnack is a private, end-to-end encrypted messenger for iOS and Android. Messages, media and files are transmitted and stored exclusively in encrypted form.',
    'site.jsonld.faq_q2': 'Is Schnack free?',
    'site.jsonld.faq_a2': 'Yes. The apps are completely free and ad-free.',
    'site.jsonld.faq_q3': 'Can the server read my messages?',
    'site.jsonld.faq_a3':
      'No. All content is end-to-end encrypted. The server stores only ciphertext and cannot access any plaintext.',
    'site.jsonld.faq_q4': 'Can I self-host Schnack?',
    'site.jsonld.faq_a4':
      'Yes. The Schnack server is open source and can be run on your own infrastructure.',
  },
  fr: {
    'site.nav.messenger': 'Messagerie privée',
    'site.nav.server': 'Schnack Server',
    'site.nav.a11y': 'Sections',

    'site.home.meta_title': 'Schnack | La messagerie privée et chiffrée',
    'site.home.meta_description':
      'Schnack est une messagerie chiffrée de bout en bout — sans pistage, sans pub, sans revente de données. Ultra simple, robuste, sûre et entièrement gratuite. Pour iOS et Android.',
    'site.home.meta_keywords':
      'messagerie, bout en bout, chiffré, e2e, privé, sécurisé, discussion, ios, android, gratuit, open source, confidentialité',
    'site.home.og_image_alt': 'Schnack — La messagerie privée et chiffrée',

    'site.home.hero_subtitle':
      "Le Nokia 6110 des réseaux sociaux — du solide, de l'honnête, sans fringale de données. Chiffré de bout en bout, ultra simple et entièrement gratuit.",
    'site.home.hero_snake': 'Et avec Schnake.',
    'site.home.appstore_a11y': "Télécharger Schnack sur l'App Store",
    'site.home.appstore_badge_alt': "Télécharger dans l'App Store",
    'site.home.version_note': "iOS sur l'App Store · Android {version} · ~42 Mo",

    'site.home.why_overline': 'Pourquoi Schnack',
    'site.home.section_title': 'Une confidentialité qui fait du bien.',
    'site.home.enc_title': 'Entièrement chiffré',
    'site.home.enc_text':
      'Chaque message, chaque photo, chaque fichier est chiffré de bout en bout — personne d’autre ne peut lire.',
    'site.home.enc_item_1': 'Messages, médias et fichiers',
    'site.home.enc_item_2': "Serveur aveugle — nous non plus, on ne voit rien",
    'site.home.enc_item_3': 'Les clés restent sur ton appareil',
    'site.home.easy_title': 'Volontairement apaisé',
    'site.home.easy_text':
      "Pas de fil, pas de chaînes, pas d'« Explorer », pas de pression sociale — juste les gens que tu connais vraiment.",
    'site.home.fast_title': 'Robuste et rapide',
    'site.home.fast_text':
      'Fiable et en temps réel. Des applis natives pour iOS et Android.',
    'site.home.games_title': 'Jouer en temps réel',
    'site.home.games_text':
      'Défie tes contacts directement dans la discussion — Backgammon, Othello et plus, en direct et en temps réel.',
    'site.home.free_title': 'Ouvert et gratuit',
    'site.home.free_text':
      'Sans pistage, sans pub, sans revente de données. Entièrement gratuit — et le serveur est open source, héberge Schnack sur ta propre instance si tu veux.',

    'site.home.demo_status': 'En ligne',
    'site.home.demo_day': "Aujourd'hui",
    'site.home.demo_msg_1': "T'as déjà le nouveau Schnack ?",
    'site.home.demo_msg_2': 'Bien sûr – tout est chiffré maintenant !',
    'site.home.demo_msg_3': "Ouah.. et c'est gratuit ?!",
    'site.home.demo_msg_4': 'Ouais, avec des jeux gratuits !',

    'site.server.meta_title': 'Schnack Server | Open source et auto-hébergé',
    'site.server.meta_description':
      'Schnack est open source : héberge ton propre serveur de messagerie privé avec une maîtrise totale de tes données.',
    'site.server.meta_keywords':
      'serveur de messagerie, auto-hébergement, open source, chiffré de bout en bout, auto-héberger, docker, souveraineté des données, elv2',
    'site.server.og_image_alt': 'Schnack Server — Open source et auto-hébergé',

    'site.server.hero_subtitle':
      'Schnack est open source. Héberge ton propre serveur de messagerie privé — contrôle total, maîtrise totale de tes données.',
    'site.server.plan_name': 'Open Source',
    'site.server.plan_price': 'Gratuit',
    'site.server.plan_price_unit': 'auto-hébergé',
    'site.server.plan_item_1': 'Toutes les fonctionnalités',
    'site.server.plan_item_2': 'Sur ta propre infrastructure',
    'site.server.plan_item_3': 'Maîtrise totale de tes données',
    'site.server.plan_item_4': 'Chiffré de bout en bout',
    'site.server.plan_cta': 'Voir le code source',
    'site.server.install_lead_strong': 'Auto-héberge en quelques minutes',
    'site.server.install_lead_rest':
      " — une seule commande, en local ou sur ton serveur (HTTPS automatique). Elle demande l'essentiel, génère tous les secrets et démarre tout.",
    'site.server.video_lead_strong': 'Voici ce que ça donne',
    'site.server.video_lead_rest': " — l'installation complète en deux minutes :",
    'site.server.note_strong': 'Bon à savoir :',
    'site.server.note_rest':
      " Les notifications push nécessitent une version dédiée de l'appli avec tes propres clés Apple/Google. Avec l'appli officielle, ton serveur auto-hébergé ne peut pas envoyer de notifications push — les messages arrivent tant que l'appli est connectée. La messagerie texte fonctionne pleinement ; pour l'envoi de photos/fichiers, il te faut un stockage compatible S3.",

    'site.download.android_small': 'Android',
    'site.download.android_cta': "Télécharger l'APK",
    'site.download.dialog_a11y': 'Installation sur Android',
    'site.download.guide_title': 'Comment installer Schnack',
    'site.download.step_1':
      'Attends la fin du téléchargement — confirme « Télécharger quand même » si besoin.',
    'site.download.step_2_prefix': 'Appuie sur le fichier ',
    'site.download.step_2_suffix': ' téléchargé (notification ou Téléchargements).',
    'site.download.step_3':
      'Si demandé : autorise l’installation « de sources inconnues » pour ton navigateur.',
    'site.download.step_4': "Confirme l'installation — c'est fini.",

    'site.copy.a11y': 'Copier la commande',
    'site.copy.copied': 'Copié',

    'site.footer.tagline': 'La messagerie privée, chiffrée de bout en bout.',
    'site.footer.contact_heading': 'Contact',
    'site.footer.contact_prefix':
      "Pour toute question sur l'appli, rends-toi sur l'App Store ou ",
    'site.footer.contact_suffix': '.',
    'site.footer.legal_heading': 'Informations légales',
    'site.footer.link_privacy': 'Confidentialité',
    'site.footer.link_terms': "Conditions d'utilisation",
    'site.footer.link_imprint': 'Mentions légales',
    'site.footer.link_status': 'État du serveur',
    'site.footer.copyright': '© 2026 Robware • Tous droits réservés',
    'site.footer.disclaimer':
      'Schnack est une messagerie chiffrée de bout en bout. Les contenus sont transmis et stockés uniquement sous forme chiffrée.',
    'site.footer.language_label': 'Langue',

    'site.jsonld.org_description':
      'Schnack est une messagerie privée, chiffrée de bout en bout, pour iOS et Android.',
    'site.jsonld.website_description':
      'La messagerie privée, chiffrée de bout en bout.',
    'site.jsonld.app_description':
      'Messagerie privée, chiffrée de bout en bout. Ultra simple, robuste, sûre — et entièrement gratuite.',
    'site.jsonld.feature_1': 'Chiffrement de bout en bout',
    'site.jsonld.feature_2': 'Interface simple et épurée',
    'site.jsonld.feature_3': 'Messages en temps réel sur iOS et Android',
    'site.jsonld.feature_4': 'Jeux multijoueurs avec tes contacts (Backgammon, Othello)',
    'site.jsonld.feature_5': 'Serveur open source, auto-hébergeable en option',
    'site.jsonld.faq_q1': "Qu'est-ce que Schnack ?",
    'site.jsonld.faq_a1':
      'Schnack est une messagerie privée, chiffrée de bout en bout, pour iOS et Android. Les messages, médias et fichiers sont transmis et stockés uniquement sous forme chiffrée.',
    'site.jsonld.faq_q2': 'Schnack est-il gratuit ?',
    'site.jsonld.faq_a2': 'Oui. Les applis sont entièrement gratuites et sans publicité.',
    'site.jsonld.faq_q3': 'Le serveur peut-il lire mes messages ?',
    'site.jsonld.faq_a3':
      'Non. Tous les contenus sont chiffrés de bout en bout. Le serveur ne stocke que du texte chiffré et ne peut accéder à aucun texte en clair.',
    'site.jsonld.faq_q4': 'Puis-je héberger Schnack moi-même ?',
    'site.jsonld.faq_a4':
      'Oui. Le serveur Schnack est open source et peut fonctionner sur ta propre infrastructure.',
  },
} satisfies Record<Locale, Record<SiteKey, string>>;
