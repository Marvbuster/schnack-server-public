// DE-Barrel — fügt alle 10 Namespaces zusammen. DE ist Schema-SSOT (Key-Herleitung für t()).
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

export const de = {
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
