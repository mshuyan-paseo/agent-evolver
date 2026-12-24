/**
 * Faithful browser host doubles for the agent-evolver verify:ui gate
 * (dispatch 82-B1, R26 G3). Aliased by esbuild over `react-native`,
 * `@getpaseo/plugin`, `@getpaseo/plugin/client` and `@getpaseo/plugin/client/ui`
 * so the REAL settings screen renders into a real DOM with a real layout engine.
 *
 * PROVENANCE (Paseo 0.22.1 desktop web bundle, read-only probe 2026-12-20):
 *  - PageLayout (module 2033): container {flex:1, surface0}; ScrollView {flex:1},
 *    contentContainerStyle ONLY {paddingBottom} (no flexGrow); content View
 *    {padding:16, paddingTop:24, width:'100%', maxWidth:720, alignSelf:'center'}
 *    — auto height; the host owns scrolling.
 *  - SettingsCard (module 779): {surface1, borderRadius:8, borderWidth:1, border,
 *    overflow:hidden}; Children.toArray over DIRECT children, one wrapper View
 *    per child, rowBorder {borderTopWidth:1} on all but the first.
 *  - SettingsRow (modules 779/782/783): card-mode baseRow {row, center,
 *    space-between, paddingVertical:16, paddingHorizontal:16, minHeight:52
 *    (pointer)} + adaptiveRow {flexWrap:wrap, columnGap:12, rowGap:12}; lead
 *    {row, center, gap:12, flexGrow:999, flexShrink:1, minWidth:0,
 *    flexBasis:hinted?120:100}; labelColumn {flexGrow:1, flexShrink:1,
 *    minWidth:0}; title {foreground, 14}; hint {foregroundMuted, 12, marginTop:4};
 *    error {statusDanger, 12, marginTop:4, role=alert}; control slot
 *    {flexGrow:0, flexShrink:1, minWidth:0, maxWidth:'100%'}.
 *  - Modal.Content desktop (module 1508): overlay absoluteFill rgba(0,0,0,0.55)
 *    center padding 24; desktopCard {overflow:hidden, width:'100%', maxWidth:520,
 *    maxHeight:'85%', flexShrink:1, minHeight:0, surface0, borderRadius:12,
 *    borderWidth:1, borderAccent}; scrollable default true →
 *    desktopScrollContainer {flexGrow:1, flexShrink:1, minHeight:0,
 *    position:relative} → ScrollView desktopScroll {flexShrink:1, minHeight:0}
 *    contentContainerStyle {flexGrow:1} → sheetContent {padding:24, gap:16} +
 *    contentGrow {flexGrow:1}; headerRow {minHeight:64, paddingHorizontal:24,
 *    paddingVertical:16, gap:8}, title {14, fontWeight 500}.
 *  - Theme scale: spacing {1:4,2:8,3:12,4:16,6:24}, fontSize {sm:12,base:14},
 *    borderRadius {lg:8,xl:12,full:9999}, opacity {50:.5}; light colors
 *    surface0 #ffffff / surface1 #fafafa / surface2 #f4f4f5 / foreground #1a1a1e
 *    / foregroundMuted #71717a / accent #20744A / destructive #b04138.
 *  - RN Web numeric lineHeight is px (module 976) — the Text double converts,
 *    which is what makes the fix-51d font-scale assertion (18 → 28px) real.
 *
 * The RPC double dispatches by contract name to fixture-registered impls
 * (fixture.jsx builds them with the REAL zod output schemas). useSettings models
 * the host settings-document contract (loading→ready, schema defaults,
 * monotonic revisions, saving window). No contracts import lives here, so the
 * SDK alias never forms a runtime cycle.
 */
import React, {
  Children, createContext, forwardRef, isValidElement, useContext, useMemo, useState, useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';

export const lightTheme = {
  colors: {
    surface0: '#ffffff', surface1: '#fafafa', surface2: '#f4f4f5', surface3: '#e4e4e7',
    foreground: '#1a1a1e', foregroundMuted: '#71717a', border: '#e4e4e7',
    borderAccent: '#a1a1aa', accent: '#20744A', accentForeground: '#ffffff',
    statusDanger: '#b04138', statusSuccess: '#20744A', statusWarning: '#d4a44a',
  },
  fontSize: { sm: 12, base: 14, lg: 16, xl: 18 },
};
export const ThemeContext = createContext(lightTheme);
export const CompactContext = createContext(false);

const DROP_PROPS = new Set([
  'shadowColor', 'shadowOffset', 'shadowOpacity', 'shadowRadius', 'elevation',
  'includeFontPadding', 'textAlignVertical', 'resizeMode', 'objectFit',
  'placeholderTextColor', 'selectionColor', 'underlineColorAndroid',
]);
const EXPAND = {
  paddingHorizontal: ['paddingLeft', 'paddingRight'],
  paddingVertical: ['paddingTop', 'paddingBottom'],
  marginHorizontal: ['marginLeft', 'marginRight'],
  marginVertical: ['marginTop', 'marginBottom'],
};
export function flat(style) {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat));
  if (typeof style === 'function') return flat(style({ pressed: false, hovered: false, focused: false }));
  return style && typeof style === 'object' ? style : {};
}
export function toCss(style) {
  const src = flat(style);
  const out = {};
  for (const [key, value] of Object.entries(src)) {
    if (value == null || DROP_PROPS.has(key)) continue;
    if (EXPAND[key]) { for (const k of EXPAND[key]) out[k] = value; continue; }
    if (key === 'lineHeight' && typeof value === 'number') { out.lineHeight = `${value}px`; continue; }
    if (key === 'fontWeight' && typeof value === 'number') { out.fontWeight = String(value); continue; }
    out[key] = value;
  }
  return out;
}
function domExtras(rest) {
  const out = {};
  for (const [key, value] of Object.entries(rest)) {
    if (key.startsWith('data-') || key.startsWith('aria-') || key === 'id' || key === 'title') out[key] = value;
  }
  return out;
}

const VIEW_BASE = {
  alignItems: 'stretch', border: '0 solid black', boxSizing: 'border-box',
  display: 'flex', flexBasis: 'auto', flexDirection: 'column', flexShrink: 0,
  margin: 0, minHeight: 0, minWidth: 0, padding: 0, position: 'relative', zIndex: 0,
};
export const View = forwardRef(function View({ children, style, testID, accessibilityLabel, accessibilityRole, accessibilityState, ...rest }, ref) {
  return (
    <div ref={ref} data-testid={testID} aria-label={accessibilityLabel} role={accessibilityRole}
      aria-disabled={accessibilityState?.disabled || undefined}
      style={{ ...VIEW_BASE, ...toCss(style) }} {...domExtras(rest)}>{children}</div>
  );
});
export function Text({ children, style, numberOfLines, accessibilityRole, accessibilityLabel, testID, ...rest }) {
  const clamp = numberOfLines ? {
    display: '-webkit-box', WebkitLineClamp: numberOfLines, WebkitBoxOrient: 'vertical', overflow: 'hidden',
  } : {};
  return (
    <span data-testid={testID} role={accessibilityRole} aria-label={accessibilityLabel}
      style={{ boxSizing: 'border-box', margin: 0, padding: 0, whiteSpace: 'pre-wrap', overflowWrap: 'break-word', ...clamp, ...toCss(style) }} {...domExtras(rest)}>{children}</span>
  );
}
export function Pressable({ children, style, onPress, disabled, accessibilityLabel, accessibilityRole, accessibilityState, testID, hitSlop, ...rest }) {
  const state = accessibilityState ?? {};
  const isDisabled = Boolean(disabled || state.disabled);
  return (
    <div role={accessibilityRole ?? 'button'} aria-label={accessibilityLabel} data-testid={testID}
      aria-disabled={isDisabled || undefined}
      aria-checked={accessibilityRole === 'checkbox' || accessibilityRole === 'radio' || accessibilityRole === 'switch' ? Boolean(state.checked) : undefined}
      aria-selected={accessibilityRole === 'tab' ? Boolean(state.selected) : undefined}
      aria-expanded={state.expanded}
      onClick={isDisabled ? undefined : onPress}
      style={{ ...VIEW_BASE, cursor: isDisabled ? 'default' : 'pointer', ...toCss(style) }} {...domExtras(rest)}>{children}</div>
  );
}
export function ScrollView({ children, style, contentContainerStyle, testID, nestedScrollEnabled, ...rest }) {
  return (
    <div data-scrollview="true" data-testid={testID}
      style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', flexGrow: 1, flexShrink: 1, overflowY: 'auto', position: 'relative', ...toCss(style) }} {...domExtras(rest)}>
      <div data-scrollview-content="true" style={{ display: 'flex', flexDirection: 'column', ...toCss(contentContainerStyle) }}>{children}</div>
    </div>
  );
}
export function TextInput({ style, defaultValue, value, onChangeText, placeholder, editable, accessibilityLabel, secureTextEntry, testID, ...rest }) {
  return (
    <input type={secureTextEntry ? 'password' : 'text'} aria-label={accessibilityLabel} data-testid={testID}
      placeholder={placeholder} disabled={editable === false}
      {...(value !== undefined ? { value } : { defaultValue: defaultValue ?? '' })}
      onChange={(event) => onChangeText?.(event.target.value)}
      style={{ boxSizing: 'border-box', font: 'inherit', ...toCss(style) }} {...domExtras(rest)} />
  );
}
export const Platform = { OS: 'web', Version: 'test' };

export const defineRpc = (contract) => contract;
export const defineSettings = (definition) => definition;
export const defineSubscription = (contract) => contract;

// ---------------------------------------------------------------------------
// host Settings* doubles (0.22.1 geometry provenance above)
// ---------------------------------------------------------------------------
export function SettingsCard({ children, testID }) {
  const theme = useContext(ThemeContext);
  return (
    <View testID={testID} data-settings-card="true" style={{
      backgroundColor: theme.colors.surface1, borderRadius: 8, borderWidth: 1,
      borderColor: theme.colors.border, overflow: 'hidden',
    }}>
      {Children.toArray(children).map((child, index) => (
        <View key={isValidElement(child) ? child.key : index} data-card-slot="true"
          style={index ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : undefined}>{child}</View>
      ))}
    </View>
  );
}
export function SettingsSection({ title, info, trailing, children, testID }) {
  const theme = useContext(ThemeContext);
  return (
    <View testID={testID} data-settings-section="true" style={{ marginBottom: 24 }}>
      <View style={{ alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12, marginLeft: 4 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{title}</Text>
        {info != null ? <Text data-section-info="true" style={{ color: theme.colors.foregroundMuted, fontSize: 12, maxWidth: 280 }}>{info}</Text> : null}
        {trailing != null ? <View style={{ height: 0, justifyContent: 'center', flexShrink: 1 }}>{trailing}</View> : null}
      </View>
      {children}
    </View>
  );
}
export const SettingsGroup = SettingsSection;

export function SettingsRow({ label, hint, error, children, testID, leading, controlLayout, errorTestID }) {
  const theme = useContext(ThemeContext);
  const compact = useContext(CompactContext);
  const hinted = Boolean(hint || error);
  return (
    <View testID={testID} data-row-label={label} style={{
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      paddingVertical: 16, paddingHorizontal: 16, minHeight: compact ? 58 : 52,
      flexWrap: 'wrap', columnGap: 12, rowGap: 12,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexGrow: 999, flexShrink: 1, minWidth: 0, flexBasis: hinted ? 120 : 100 }}>
        {leading ? <View style={{ flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}>{leading}</View> : null}
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
          {label ? <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>{label}</Text> : null}
          {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 4 }}>{hint}</Text> : null}
          {error ? <Text accessibilityRole="alert" testID={errorTestID} style={{ color: theme.colors.statusDanger, fontSize: 12, marginTop: 4 }}>{error}</Text> : null}
        </View>
      </View>
      {children ? (
        <View style={controlLayout === 'fill'
          ? { flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, maxWidth: '100%' }
          : { flexGrow: 0, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>{children}</View>
      ) : null}
    </View>
  );
}
export function SettingsSwitch({ value, onValueChange, disabled, ...row }) {
  const theme = useContext(ThemeContext);
  return (
    <SettingsRow {...row}>
      <Pressable accessibilityRole="switch" accessibilityLabel={row.label}
        accessibilityState={{ checked: Boolean(value), disabled: Boolean(disabled) }}
        disabled={disabled} onPress={() => onValueChange(!value)} style={{
          width: 34, height: 20, borderRadius: 9999, flexShrink: 0,
          backgroundColor: value ? theme.colors.accent : theme.colors.surface3,
          alignItems: value ? 'flex-end' : 'flex-start', justifyContent: 'center',
          opacity: disabled ? 0.5 : 1, padding: 2,
        }}>
        <View style={{ width: 16, height: 16, borderRadius: 9999, backgroundColor: '#ffffff' }} />
      </Pressable>
    </SettingsRow>
  );
}
export function Icon({ name, size = 16, color }) {
  return <span data-icon={name} style={{ display: 'inline-block', width: size, height: size, flexShrink: 0, boxSizing: 'border-box', border: `1px solid ${color ?? 'currentColor'}`, borderRadius: 2 }} />;
}
/** Host Markdown renders formatted markdown; for layout/click fidelity the
 * double keeps the full text as a pre-wrap block (no syntax highlighting). */
export function Markdown({ children }) {
  return <div data-markdown="true" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>{children}</div>;
}
const toastApi = {
  show(message, options) { window.__toastShows.push({ message, variant: options?.variant ?? 'default' }); },
  error(message) { window.__toastErrors.push(message); },
};
export function useToast() { return toastApi; }
export async function copyText(text) { window.__copied = text; }

// ---------------------------------------------------------------------------
// Modal / Modal.Content — faithful Paseo 0.22.4 adaptive presentation
// (provenance: installed D:\software\Paseo\resources\app-dist web bundle, module 1508
//  AdaptiveModalSheet + 1501 safe-area/keyboard helpers, read-only probe 2026-12-24):
//  - getDialogPresentation(isCompact, hasDom): compact => surface "sheet" (stack host,
//    back "dismiss"); non-compact web => surface "dialog" (portal, back "close").
//  - Sheet (compact): BottomSheetModal with snapPoints ["65%","90%"], index 0,
//    enableDynamicSizing false, keyboardBehavior getCompactSheetKeyboardBehavior =>
//    "extend" on web, keyboardBlurBehavior "restore", surface0 with rounded top
//    corners and a drag handle. The visible sheet therefore starts at the 65% snap
//    point; with a soft keyboard the container is inset by the keyboard height and
//    the sheet extends upward only within the remaining space above the keyboard.
//  - Sheet content V(): header row (minHeight 64, padding 16/24) + scrollable body
//    ScrollView {flexGrow:1, flexShrink:1, minHeight:0} whose content container is
//    {flexGrow:1} plus useBottomSheetSafeAreaPaddingStyle(scrollable && !footer):
//    paddingBottom = max(0, safeAreaBottom - effectiveKeyboardHeight); then a
//    {flexGrow:1, padding:24, gap:16} content View. Scrolling belongs to the host.
//  - Desktop (non-compact): desktopCard {maxWidth:520, maxHeight:"85%", flexShrink:1,
//    minHeight:0} centered in a 24px-padded overlay; ScrollView content {flexGrow:1}
//    with {padding:24, gap:16, flexGrow:1}; scroll track {flexShrink:1, minHeight:0}.
//  - Insets are simulated for real-browser tests through CSS variables on <html>
//    (window.fixture.setKeyboardInset / setSafeArea), default 0 like a desktop host.
// ---------------------------------------------------------------------------
export function Modal({ title, open, onOpenChange, children }) {
  const theme = useContext(ThemeContext);
  const compact = useContext(CompactContext);
  if (!open) return null;
  const closeButton = (
    <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => onOpenChange(false)}
      style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 8, flexShrink: 0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 16 }}>✕</Text>
    </Pressable>
  );
  const header = (
    <div data-modal-header="true" style={{ borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: theme.colors.border, flexShrink: 0 }}>
      <div style={{ minHeight: 64, paddingLeft: 24, paddingRight: 24, paddingTop: 16, paddingBottom: 16, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, boxSizing: 'border-box' }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 14, fontWeight: '500', color: theme.colors.foreground }}>{title}</span>
        </div>
        {closeButton}
      </div>
    </div>
  );
  if (compact) {
    // Bottom sheet: anchored above the simulated soft-keyboard inset, height capped by
    // both the initial 65% snap point and the space left above the keyboard.
    return createPortal(
      <div data-modal-overlay="true" data-modal-presentation="sheet" style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.45)', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'stretch',
        paddingTop: 'var(--paseo-safe-area-top, 0px)', paddingBottom: 'var(--paseo-keyboard-inset, 0px)', zIndex: 1000,
      }}>
        <div role="dialog" aria-modal="true" aria-label={title} data-modal-card="true" data-surface="sheet" style={{
          overflow: 'hidden', width: '100%', flexShrink: 1, minHeight: 0,
          height: 'min(65vh, calc(100vh - var(--paseo-keyboard-inset, 0px) - var(--paseo-safe-area-top, 0px)))',
          maxHeight: '100%', backgroundColor: theme.colors.surface0,
          borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: 1, borderBottomWidth: 0,
          borderStyle: 'solid', borderColor: theme.colors.borderAccent,
          display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        }}>
          <div data-sheet-handle="true" style={{ height: 24, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ width: 36, height: 4, borderRadius: 9999, backgroundColor: theme.colors.borderAccent }} />
          </div>
          {header}
          {children}
        </div>
      </div>,
      document.body,
    );
  }
  return createPortal(
    <div data-modal-overlay="true" style={{
      position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.55)',
      display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 24, zIndex: 1000,
    }}>
      <div role="dialog" aria-modal="true" aria-label={title} data-modal-card="true" data-surface="dialog" style={{
        overflow: 'hidden', width: '100%', maxWidth: 520, maxHeight: '85%', flexShrink: 1,
        minHeight: 0, backgroundColor: theme.colors.surface0, borderRadius: 12,
        borderWidth: 1, borderStyle: 'solid', borderColor: theme.colors.borderAccent,
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
      }}>
        {header}
        {children}
      </div>
    </div>,
    document.body,
  );
}
Modal.Content = function ModalContent({ children, style, contentContainerStyle, scrollable = true }) {
  const compact = useContext(CompactContext);
  if (compact) {
    // Paseo 0.22.4 sheet content: host-owned ScrollView + safe-area/keyboard padding wrapper.
    const safeAreaPaddingBottom = 'max(0px, calc(var(--paseo-safe-area-bottom, 0px) - var(--paseo-keyboard-inset, 0px)))';
    if (!scrollable) {
      return (
        <div data-modal-static="true" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', boxSizing: 'border-box', ...toCss(style) }}>
          <View data-sheet-safe-area="true" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, paddingBottom: safeAreaPaddingBottom, ...toCss(contentContainerStyle) }}>
            {children}
          </View>
        </div>
      );
    }
    return (
      <div data-modal-scroll-container="true" style={{
        flexGrow: 1, flexShrink: 1, minHeight: 0, position: 'relative',
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box', ...toCss(style),
      }}>
        <ScrollView style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ flexGrow: 1 }}>
          <View data-sheet-safe-area="true" style={{ flexGrow: 1, paddingBottom: safeAreaPaddingBottom }}>
            <View style={{ padding: 24, gap: 16, flexGrow: 1, ...toCss(contentContainerStyle) }}>{children}</View>
          </View>
        </ScrollView>
      </div>
    );
  }
  if (!scrollable) {
    return (
      <View style={{ flexShrink: 1, minHeight: 0, ...toCss(style) }}>
        <View style={{ padding: 24, gap: 16, flexShrink: 1, minHeight: 0, ...toCss(contentContainerStyle) }}>{children}</View>
      </View>
    );
  }
  return (
    <div data-modal-scroll-container="true" style={{
      flexGrow: 1, flexShrink: 1, minHeight: 0, position: 'relative',
      display: 'flex', flexDirection: 'column', boxSizing: 'border-box', ...toCss(style),
    }}>
      <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={{ padding: 24, gap: 16, flexGrow: 1, ...toCss(contentContainerStyle) }}>{children}</View>
      </ScrollView>
    </div>
  );
};

// ---------------------------------------------------------------------------
// PageLayout shell — faithful 0.22.1 settings-detail container (module 2033)
// ---------------------------------------------------------------------------
export function PageLayout({ title, testID, children, width = 'default' }) {
  const theme = useContext(ThemeContext);
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View data-page-header="true" style={{ height: 48, flexShrink: 0, justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: '500' }}>{title}</Text>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 0 }} testID={testID}>
        <View style={{ padding: 16, paddingTop: 24, width: '100%', maxWidth: width === 'wide' ? 1080 : 720, alignSelf: 'center' }}>
          {children}
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// @getpaseo/plugin/client doubles
// ---------------------------------------------------------------------------
export function useRpc(contract) {
  return React.useCallback(async (input) => {
    controls.rpcCalls.push({ name: contract.name, input });
    const impl = controls.rpcImpls[contract.name];
    if (!impl) throw new Error(`[verify:ui] no fixture impl for rpc ${contract.name}`);
    const result = await impl(input ?? {});
    // fix-154 AE-01: verify-ui binds the REAL server sanitizeForRpc here so the
    // stand-in host returns exactly what the plugin boundary emits to the modal.
    if (contract.name === 'evolver.tool-library' && typeof window.__evolverSanitizeToolLibrary === 'function') {
      return window.__evolverSanitizeToolLibrary(result);
    }
    return result;
  }, [contract.name]);
}
export async function openExternalUrl(url) { controls.externalUrls.push(url); }

const settingsStores = new Map();
function storeFor(def) {
  let store = settingsStores.get(def.id);
  if (store) return store;
  const listeners = new Set();
  let snapshot = { status: 'loading', values: null, revision: '0', saving: false, saveError: null };
  const emit = () => { for (const listener of [...listeners]) listener(); };
  store = {
    def,
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    current: () => snapshot,
    async save(values, expectedRevision) {
      snapshot = { ...snapshot, saving: true }; emit();
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (expectedRevision !== snapshot.revision) {
        snapshot = { ...snapshot, saving: false }; emit();
        return false;
      }
      const parsed = def.schema.safeParse(values);
      if (!parsed.success) {
        snapshot = { ...snapshot, saving: false, saveError: '设置校验失败，请检查输入。' }; emit();
        return false;
      }
      snapshot = { status: 'ready', values: parsed.data, revision: String(Number(snapshot.revision) + 1), saving: false, saveError: null };
      emit();
      return true;
    },
    async reset() {
      snapshot = { status: 'ready', values: def.schema.parse({}), revision: String(Number(snapshot.revision) + 1), saving: false, saveError: null };
      emit();
      return true;
    },
    async reload() { emit(); },
  };
  settingsStores.set(def.id, store);
  setTimeout(() => {
    snapshot = { status: 'ready', values: def.schema.parse({}), revision: '1', saving: false, saveError: null };
    emit();
  }, 0);
  return store;
}
export function useSettings(def) {
  const store = storeFor(def);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return useMemo(() => ({
    status: snapshot.status,
    values: snapshot.values,
    revision: snapshot.revision,
    saving: snapshot.saving,
    saveError: snapshot.saveError,
    save: (values, revision) => store.save(values, revision),
    reset: () => store.reset(),
    reload: () => store.reload(),
  }), [snapshot, store]);
}

// ---------------------------------------------------------------------------
// fixture controls (RPC impls are registered by fixture.jsx with real schemas)
// ---------------------------------------------------------------------------
export const controls = window.fixture = {
  rpcImpls: {},
  rpcCalls: [],
  externalUrls: [],
  stores: settingsStores,
  reset() {
    settingsStores.clear();
    controls.rpcCalls.length = 0;
    controls.externalUrls.length = 0;
    window.__toastShows.length = 0;
    window.__toastErrors.length = 0;
  },
};
window.__toastShows = [];
window.__toastErrors = [];
window.__copied = null;

// ---------------------------------------------------------------------------
// Simulated host insets for the compact bottom-sheet acceptance gate (228-A AE-R4).
// Defaults are 0px (desktop host); tests drive them through window.fixture below.
// ---------------------------------------------------------------------------
const hostInsets = { keyboard: 0, safeAreaTop: 0, safeAreaBottom: 0 };
function applyHostInsets() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--paseo-keyboard-inset', `${hostInsets.keyboard}px`);
  root.style.setProperty('--paseo-safe-area-top', `${hostInsets.safeAreaTop}px`);
  root.style.setProperty('--paseo-safe-area-bottom', `${hostInsets.safeAreaBottom}px`);
}
applyHostInsets();
Object.assign(controls, {
  hostInsets,
  setKeyboardInset(px) {
    hostInsets.keyboard = Math.max(0, Math.round(Number(px) || 0));
    applyHostInsets();
  },
  setSafeArea({ top = 0, bottom = 0 } = {}) {
    hostInsets.safeAreaTop = Math.max(0, Math.round(Number(top) || 0));
    hostInsets.safeAreaBottom = Math.max(0, Math.round(Number(bottom) || 0));
    applyHostInsets();
  },
});
const resetHostInsets = controls.reset.bind(controls);
controls.reset = function resetWithHostInsets() {
  resetHostInsets();
  hostInsets.keyboard = 0;
  hostInsets.safeAreaTop = 0;
  hostInsets.safeAreaBottom = 0;
  applyHostInsets();
};
