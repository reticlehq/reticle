/**
 * The front door.
 *
 * The part of the computer realm that needs no operating system: the element shape every
 * reader gives, the tree text an agent reads, and the effect of an action.
 */
export { UiRole, place } from './ui-node.js';
export type { Placed, UiNode } from './ui-node.js';
export { AxNodeSchema, fromAx } from './mac/from-ax.js';
export type { AxNode, FromAx } from './mac/from-ax.js';
export { RefTable, writeLines } from './lines.js';
export { ChangeKind, EffectKind, changeLine, effectOf } from './effect.js';
export type { Change, Effect } from './effect.js';
export { ComputerRealm } from './computer-realm.js';
export type { ComputerRealmDeps, Described } from './computer-realm.js';
export { CU_SURFACE, CuChannel, CuSummary } from './channels.js';
export { ActKind, ActRefusal, Delivery } from './driver.js';
export type { ActOutcome, ActRequest, SettingChange, UiDriver, UiRead } from './driver.js';
export { MacDriver, servingHelper } from './mac/mac-driver.js';
export { TERMINAL_LINES_SHOWN, TerminalDriver, TerminalName } from './terminal/terminal-driver.js';
export type { ProcessEvents, ProcessPort, StartProcess } from './terminal/terminal-driver.js';
export { nodeProcess, terminalCommandOf, terminalJoined } from './terminal/serve.js';
export { PIXELS_CHANGED_SIGNAL } from './driver.js';
export {
  helperLaunch,
  makeRunnable,
  mustBuild,
  panelMissingMessage,
  panelProgram,
  WINDOWS_HELPER_SCRIPT,
} from './win/helper-launch.js';
export type { HelperLaunch } from './win/helper-launch.js';
export type { MacDriverInput, RunHelper } from './mac/mac-driver.js';
export {
  CLIPBOARD_CHANGED_SIGNAL,
  DISK_WROTE_SIGNAL,
  FILE_SIGNAL_PREFIX,
  HUMAN_DONE,
  PEER_ACTIONS,
  PEER_COMMANDS,
  PeerCommands,
  SETTINGS_CHANGED_SIGNAL,
} from './peer/commands.js';
export type { Emit, PeerCommandsDeps } from './peer/commands.js';
export { connectPeer } from './peer/peer.js';
export { PIN_WAIT_MS, PinnedDriver, findWindow } from './pin/pin.js';
export type { PinnedWindow, WindowPin } from './pin/pin.js';
export type { Peer, PeerInput } from './peer/peer.js';
export {
  OWNER_SETTINGS_FILE,
  STOPPED_FILE,
  ASK_AGAIN_FILE,
  withAskAgain,
  STOPPED_THIS_TASK,
  clearLegacyStop,
  attachPlan,
  panelPlan,
  wantsPanel,
  inCoworkVm,
  COWORK_VM_MESSAGE,
  electronWarning,
  isElectron,
  joinedAnswer,
  pickApp,
  withOwnerLimits,
} from './attach.js';
export type { AttachPlan } from './attach.js';
export { doctorReport } from './doctor.js';
export type { DoctorFacts, DoctorReport } from './doctor.js';
export { HudEffect } from './hud/port.js';
export type { HudPort } from './hud/port.js';
export { macHud } from './mac/mac-hud.js';
export { followHookStream, sendPanelControl } from './hud/hook-feed.js';
