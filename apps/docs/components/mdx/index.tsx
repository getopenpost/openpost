import { AgentPrompt } from "./agent-prompt";
import { BeforeYouStart, Kbd, SectionHero } from "./blocks";
import { Callout } from "./callout";
import {
  Card,
  Cards,
  FeatureTile,
  FeatureTiles,
  Journey,
  LinkGrid,
  TaskCard,
  TaskCards,
  WhatsNext,
} from "./cards";
import { Demo } from "./demo";
import { Screenshot } from "./screenshot";
import { Step, Steps } from "./steps";
import { Tab, Tabs } from "./tabs";

/**
 * Components every documentation page can use without an import. Authoring
 * rules live in `apps/docs/README.md`; `scripts/generate-agent-surfaces.mjs`
 * renders each one into the page's Markdown copy.
 */
export const docsComponents = {
  AgentPrompt,
  BeforeYouStart,
  Callout,
  Card,
  Cards,
  Demo,
  FeatureTile,
  FeatureTiles,
  Journey,
  Kbd,
  LinkGrid,
  Screenshot,
  SectionHero,
  Step,
  Steps,
  Tab,
  Tabs,
  TaskCard,
  TaskCards,
  Video: Demo,
  WhatsNext,
};
