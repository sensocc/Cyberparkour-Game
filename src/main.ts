/**
 * Entry point.
 *
 * Wires the four layers together - simulation (`Game`), presentation (`GameUi`),
 * input and diagnostics - and installs the global crash handlers.
 *
 * Boot happens in two phases so the title screen is up immediately rather than
 * waiting on the network: the shell (DOM, UI, crash reporter) is built first,
 * then the flat textures are loaded, then the game is created. Everything that
 * can fail does so *after* the reporter is installed, so even a broken start-up
 * produces a downloadable report.
 */

import './style.css';

import { DEFAULT_CONFIG } from './core/config.js';
import { buildCity } from './game/level/city.js';
import { DEFAULT_SETTINGS, normaliseSettings, prefersReducedMotion, readSettings, type GameSettings } from './core/settings.js';
import { logger, type LogBuffer } from './core/log.js';
import { APP_VERSION, DEMO_LABEL } from './core/version.js';
import {
  emptyGameState,
  type CrashEnvironment,
  type CrashGameState,
} from './diagnostics/crashReport.js';
import { CrashReporter } from './diagnostics/crashReporter.js';
import {
  ConsoleCrashSink,
  CRASH_STORAGE_KEY,
  MemoryCrashSink,
  StorageCrashSink,
  resolveStore,
  type KeyValueStore,
} from './diagnostics/crashSinks.js';
import { createAudio, type AudioOutput } from './audio/engine.js';
import { loadSfxSamples } from './audio/samples.js';
import { Game } from './game/game.js';
import { CITY_ENVIRONMENT } from './game/level/environment.js';
import type { LevelDefinition } from './game/level/levelData.js';
import { InputState } from './input/inputState.js';
import { TouchControls } from './input/touchControls.js';
import { isCoarsePointer } from './core/device.js';
import { disposeSceneAssets, loadSceneAssets } from './render/assets.js';
import { disposePropModels, loadPropModels } from './render/propModels.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { NO_ASSETS, type SceneAssets } from './render/types.js';
import { GameView } from './render/view.js';
import { GameHud } from './ui/gameHud.js';
import { DebugHud } from './ui/hud.js';
import { copyReport, downloadReport, downloadReports } from './ui/reportIO.js';
import { GameUi } from './ui/screens.js';
import { AccountClient } from './online/account.js';
import { AccountController, describeAccountError } from './online/accountController.js';

export interface CyberparkourHandle {
  readonly game: Game;
  readonly reporter: CrashReporter;
  readonly logs: LogBuffer;
}

function requireElement<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Required element #${id} is missing from the document.`);
  return node as T;
}

/** Everything that exists before the renderer does. */
interface Shell {
  readonly app: HTMLElement;
  readonly canvasHost: HTMLElement;
  readonly input: InputState;
  readonly hud: DebugHud;
  readonly gameHud: GameHud;
  readonly ui: GameUi;
  readonly reporter: CrashReporter;
  /** Where the best time is kept. Shared with the crash reporter's storage. */
  readonly store: KeyValueStore;
  /** The one audio backend, shared by the game and the menus. */
  readonly audio: AudioOutput;
  /** What the player chose, read once at boot and applied by the game. */
  readonly settings: GameSettings;
  /** On-screen controls, built when the primary pointer is touch. */
  readonly touchControls: TouchControls | null;
  /** Assigned once the game exists; the UI callbacks read it lazily. */
  readonly holder: { game: Game | null };
  /** Who is logged in, and the only thing that talks to the account API. */
  readonly accounts: AccountController;
}

/**
 * Builds the audio backend.
 *
 * Browsers will not start an audio context until a user gesture, so this only
 * creates it; `Game.start()` resumes it from the click that begins play.
 */
function createAudioBackend(): AudioOutput {
  return createAudio({
    config: DEFAULT_CONFIG,
    // The recorded Kenney samples upgrade the most-heard cues; the synthesiser
    // covers every one of them until (and unless) the recordings arrive.
    sampleLoader: (context) => loadSfxSamples(context),
  });
}

/**
 * The level, built once the crash reporter exists.
 *
 * The city is deterministic - the same seed is the same city - so it is built once and reused for
 * the life of the page. It used to be built at *module load*, before the shell: a generator bug
 * then threw before the reporter was installed, which is a blank page with a stack trace in the
 * console - the one failure mode the reporter exists to prevent. Building it here, after
 * `createShell`, lets a failure reach `reporter.capture` and show a downloadable report; and the
 * wait is behind a title screen rather than a blank page.
 */
function buildWorld(): LevelDefinition {
  // **The level is its sky and its sun; the city generator supplies the rest.** That is literally
  // all `buildCity` keeps from the level it is handed - props, spawn, checkpoints, pickups, finish,
  // lifts, doors, smoke and kill plane are all replaced by what the generator places. V2.0.3 made
  // that explicit, so the browser bundle no longer carries the hand-authored district the game
  // stopped using in V0.7.
  return buildCity({
    id: 'neon-grid',
    name: 'Neon Grid',
    spawn: { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0 },
    killPlaneY: CITY_ENVIRONMENT.backdrop.baseY - 9,
    environment: CITY_ENVIRONMENT,
    props: [],
    checkpoints: [],
  });
}

function createShell(): Shell {
  const app = requireElement('app');
  const canvasHost = requireElement('canvas-host');
  const uiRoot = requireElement('ui-root');

  const store = resolveStore();
  // Read once, before anything that needs them: the input layer, the camera and the
  // mixer are all constructed from what the player chose last time. The operating
  // system's motion preference is the fallback for a player who has never chosen.
  // A coarse pointer is the fallback for *quality*: a phone starts on Low rather
  // than High, because it is the same GPU under a thermal ceiling the desktop never
  // hits. Both fallbacks yield to an explicit stored choice.
  const touch = isCoarsePointer();
  const settings = readSettings(store, prefersReducedMotion(), touch);

  const input = new InputState(settings.bindings);
  const audio = createAudioBackend();

  // The game and the UI reference each other, so the game is published through
  // a holder that the UI callbacks read lazily.
  const holder: { game: Game | null } = { game: null };

  const hud = new DebugHud(uiRoot);
  const gameHud = new GameHud();
  uiRoot.append(gameHud.element);

  const storageSink = new StorageCrashSink(store, CRASH_STORAGE_KEY, 10);
  const memorySink = new MemoryCrashSink(50);

  /** Reports recovered from an earlier session, shown as a banner. */
  const recovered = storageSink.read();

  // **Who is logged in, created before the UI that draws it.**
  //
  // The controller owns the auth state and the only fetch calls; the UI subscribes and redraws.
  // That is what makes "the menu updates immediately after login" true without a reload.
  const accounts = new AccountController(new AccountClient());

  const ui = new GameUi({
    root: uiRoot,
    version: APP_VERSION,
    settings,
    touch,
    callbacks: {
      onStart: () => holder.game?.start(),
      onResume: () => holder.game?.resume(),
      onRestart: () => holder.game?.restart(),
      onQuit: () => holder.game?.quit(),
      onRespawn: () => holder.game?.respawn(),
      onMainMenu: () => holder.game?.toMainMenu(),
      onDownloadReport: (report) => {
        const ok = downloadReport(report);
        ui.toast(ok ? 'Crash report downloaded.' : 'The browser blocked the download.');
      },
      onCopyReport: (report) => {
        void copyReport(report).then((ok) => {
          ui.toast(
            ok
              ? 'Crash report copied to the clipboard.'
              : 'Copy failed - select the text and copy it manually.',
          );
        });
      },
      onDownloadRecovered: () => {
        const ok = downloadReports(recovered, 'cyberparkour-crash-reports.json');
        ui.toast(ok ? 'Recovered reports downloaded.' : 'The browser blocked the download.');
      },
      // The game is the one that clamps, applies and stores, so the screen is
      // redrawn from its answer rather than from what was asked for.
      onSettingsChange: (patch) => {
        if (holder.game) holder.game.updateSettings(patch);
        else ui.setSettings(normaliseSettings({ ...settings, ...patch }));
      },
      onSettingsReset: () => {
        if (holder.game) holder.game.resetSettings();
        else ui.setSettings(DEFAULT_SETTINGS);
      },
      // **Every account action funnels through the controller and ends in `setAccount`.** The
      // panel is disabled while a request is in flight, so a double-click cannot register twice,
      // and any failure is a message under the form rather than a thrown error in the console.
      onAccountLogin: (login, password) => {
        ui.accounts.setBusy(true);
        void accounts
          .login(login, password)
          .then(() => {
            ui.toast('Logged in.');
            // **Back to the menu they came from**, not a hardcoded one. The buttons exist on the
            // title screen and in the pause menu now, so always returning to the pause screen
            // would drop a player who signed in before starting a run onto a "PAUSED" screen
            // with a Resume button and no run behind it. `goBack` returns to whichever menu
            // opened the account panel.
            ui.goBack();
          })
          .catch((error: unknown) => ui.accounts.setError(describeAccountError(error)))
          .finally(() => ui.accounts.setBusy(false));
      },
      onAccountRegister: (login, password, confirmPassword) => {
        ui.accounts.setBusy(true);
        void accounts
          .register(login, password, confirmPassword)
          .then(() => {
            ui.toast('Account created.');
            ui.goBack();
          })
          .catch((error: unknown) => ui.accounts.setError(describeAccountError(error)))
          .finally(() => ui.accounts.setBusy(false));
      },
      onAccountLogout: () => {
        ui.accounts.setBusy(true);
        void accounts
          .logout()
          .then(() => {
            ui.toast('Logged out.');
            ui.goBack();
          })
          .finally(() => ui.accounts.setBusy(false));
      },
      onAccountSetUsername: (username) => {
        ui.accounts.setBusy(true);
        void accounts
          .setUsername(username)
          .then((account) => {
            ui.accounts.applyUsername(account);
            ui.toast('Username updated.');
          })
          .catch((error: unknown) => ui.accounts.setError(describeAccountError(error)))
          .finally(() => ui.accounts.setBusy(false));
      },
    },
  });

  // The menu reflects the auth state from the first render onwards.
  accounts.subscribe((account) => ui.setAccount(account));

  if (recovered.length > 0) {
    ui.setRecoveredReports(recovered);
    logger.warn('app', `${recovered.length} crash report(s) recovered from an earlier session`);
  }

  const reporter = new CrashReporter({
    version: APP_VERSION,
    sinks: [new ConsoleCrashSink(), memorySink, storageSink],
    logBuffer: logger,
    logTail: 80,
    getGameState: (): CrashGameState => {
      const game = holder.game;
      if (!game) return emptyGameState();

      const snapshot = game.snapshot();
      return {
        levelId: snapshot.levelId,
        frameCount: snapshot.stats.frames,
        elapsedSeconds: snapshot.stats.elapsedSeconds,
        fps: snapshot.stats.fps,
        player: snapshot.player,
      };
    },
    getEnvironment: (): CrashEnvironment => ({
      userAgent: navigator.userAgent,
      url: location.href,
      language: navigator.language,
      viewport: {
        width: globalThis.innerWidth,
        height: globalThis.innerHeight,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
      },
      pointerLocked: document.pointerLockElement !== null,
      renderer: holder.game?.rendererInfo ?? null,
    }),
    // The single presentation point for every captured failure, including
    // errors that never passed through the game loop.
    onCapture: (report) => {
      ui.showCrash(report);
    },
  });

  reporter.install();
  logger.info('app', `${DEMO_LABEL} booting`);

  // Menu sounds. The game cannot do this: it is not the thing being clicked, and a
  // button that makes no noise is a button the player is not sure they pressed.
  uiRoot.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('button')) return;
    // The first click of a session is also the gesture that lets the audio context
    // start, which is why this resumes rather than assuming.
    audio.resume();
    audio.play({ kind: 'ui-click' });
  });

  ui.showStart();

  // **A returning player is logged in before the menu is read.** `restore` asks the server about
  // the cookie; a live session flips the menu to its logged-in state, and anything else (no
  // cookie, expired session, no network) leaves it logged out. Deliberately not awaited: the
  // title screen must appear immediately, and the buttons correct themselves a moment later.
  void accounts.restore();

  // The touch layer is built once and lives for the session, attached but hidden until the game
  // is actually playing - `Game.setStatus` flips it. Built only on a coarse pointer, so a desktop
  // never carries the stick or its listeners.
  const touchControls = isCoarsePointer() ? new TouchControls({ target: ui.root, input, lookSensitivity: settings.touchSensitivity }) : null;
  touchControls?.attach();
  touchControls?.setVisible(false);

  return { app, canvasHost, input, hud, gameHud, ui, reporter, store, settings, audio, holder, touchControls, accounts };
}

/** Loads the flat textures and prop models, degrading to flat colours rather than failing. */
async function loadAssets(): Promise<SceneAssets> {
  try {
    const [textures, props] = await Promise.all([loadSceneAssets(), loadPropModels(new GLTFLoader())]);
    return { ...textures, props };
  } catch (error) {
    logger.warn('app', 'scene textures could not be loaded - using flat colours', {
      error: String(error),
    });
    return NO_ASSETS;
  }
}

function createGame(shell: Shell, level: LevelDefinition, assets: SceneAssets): CyberparkourHandle {
  // From here on, anything thrown is captured and shown rather than lost.
  const game = new Game({
    host: shell.canvasHost,
    pointerLockTarget: shell.app,
    ui: shell.ui,
    hud: shell.hud,
    gameHud: shell.gameHud,
    input: shell.input,
    touchControls: shell.touchControls ?? undefined,
    crashReporter: shell.reporter,
    logBuffer: logger,
    config: DEFAULT_CONFIG,
    level,
    store: shell.store,
    settings: shell.settings,
    onSettingsChange: (next) => shell.ui.setSettings(next),
    audio: shell.audio,
    createView: (canvas, definition, config) =>
      new GameView({ canvas, definition, config, assets }),
    onStatusChange: (status) => {
      logger.debug('app', `status -> ${status}`);
    },
  });
  shell.holder.game = game;

  globalThis.addEventListener('pagehide', () => {
    logger.info('app', 'page hidden - releasing resources');
    shell.reporter.uninstall();
    game.dispose();
    // The view borrows the textures, so this is the only place they are freed.
    disposeSceneAssets(assets);
    disposePropModels(assets.props);
  });

  logger.info('app', 'ready');
  return { game, reporter: shell.reporter, logs: logger };
}

/** Last-resort panel for a failure that happened before the UI existed. */
function renderBootFailure(error: unknown): void {
  const root = document.getElementById('ui-root') ?? document.body;
  const panel = document.createElement('div');
  panel.className = 'screen screen--crash';

  const inner = document.createElement('div');
  inner.className = 'panel';

  const heading = document.createElement('h2');
  heading.className = 'screen__heading screen__heading--error';
  heading.textContent = 'Cyberparkour failed to start';

  const detail = document.createElement('pre');
  detail.className = 'crash__stack';
  detail.textContent = error instanceof Error ? (error.stack ?? error.message) : String(error);

  inner.append(heading, detail);
  panel.append(inner);
  root.append(panel);
}

/**
 * Lets the browser paint the title screen before the synchronous city build blocks the thread.
 *
 * Two animation frames, not one: a `requestAnimationFrame` callback runs *before* its frame's
 * paint, so a single frame would still build the city ahead of the first paint. Scheduling the
 * second frame from inside the first guarantees a paint in between - the title appears, and the
 * city then builds behind it.
 */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

let shell: Shell | null = null;

try {
  shell = createShell();
  // The reporter is installed, so a failure here produces a report rather than a blank page. The
  // yield before the build is the title screen's chance to paint: the city generation is a
  // synchronous half-second, and without it the player would stare at a blank page for the whole
  // of it.
  await yieldToBrowser();
  const level = buildWorld();
  shell.ui.setLevelName(level.name);
  const assets = await loadAssets();
  const handle = createGame(shell, level, assets);

  // Handy in the devtools console: `cyberparkour.game.snapshot()`.
  (globalThis as { cyberparkour?: CyberparkourHandle }).cyberparkour = handle;
} catch (error) {
  logger.error('app', 'boot failed', { error: String(error) });
  // If the reporter made it up, the crash screen is already showing; otherwise
  // fall back to a plain message rather than a blank page.
  if (!shell) renderBootFailure(error);
}
