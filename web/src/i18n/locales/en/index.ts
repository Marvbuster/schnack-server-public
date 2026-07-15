// EN-Barrel — Fallback-Locale (i18n.md E1). Key-Parität zu DE via satisfies in den Modulen.
import { call } from "./call";
import { common } from "./common";
import { login } from "./login";
import { shell } from "./shell";
import { chatList } from "./chatList";
import { conversation } from "./conversation";
import { contacts } from "./contacts";
import { composer } from "./composer";
import { media } from "./media";
import { errors } from "./errors";
import { location } from "./location";

export const en = {
  common,
  login,
  shell,
  chatList,
  conversation,
  contacts,
  composer,
  media,
  errors,
  call,
  location,
} as const;
