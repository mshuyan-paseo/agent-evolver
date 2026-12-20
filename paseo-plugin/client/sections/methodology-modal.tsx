import { Modal, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { EvolverInspectResult } from "../../shared/contracts.ts";
import {
  candidateStatusLabel, domainLabel, hardenMechanismLabel, mistakeClassLabel,
  parseChangelogVersions, parsePrincipleCard, principleStatusLabel,
  type ChangelogVersion,
} from "../../shared/plain-labels.ts";
import { ActionButton, ActionRow, Divided, FieldRow, MoreOptions, Pill, TabBar, type Theme } from "./common.tsx";

const tabs = [
  { id: "principles", title: "原则" },
  { id: "skills", title: "技能" },
  { id: "candidates", title: "候选" },
  { id: "history", title: "历史" },
] as const;

type Principle = NonNullable<EvolverInspectResult["manifest"]>["principles"][number];
type Candidate = EvolverInspectResult["candidates"][number];

function Document({ label, hint, markdown, theme, path }: {
  label: string; hint?: string; markdown: string | null; theme: Theme; path?: string;
}) {
  const [open, setOpen] = useState(false);
  // fix-51d G4-07: scale with the host accessibility font size (numeric fallback for
  // older hosts); lineHeight stays proportional (default 14 -> 22).
  const fontSize = theme.fontSize?.base ?? 14;
  if (markdown === null) return <SettingsRow label={label} hint={hint ?? "此文档暂无可读取的内容。"} />;
  return <Divided theme={theme}>
    <ActionRow label={label} hint={hint} actionLabel={open ? "收起全文" : "查看全文"} onPress={() => setOpen(!open)} theme={theme} />
    {open && path && <Text style={{
      color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12,
      paddingHorizontal: 12, paddingTop: 8,
    }}>{path}</Text>}
    {open && <Text selectable style={{
      color: theme.colors.foreground, backgroundColor: theme.colors.surface0,
      fontSize, lineHeight: Math.round(fontSize * 1.55),
      paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8,
    }}>{markdown || "此文档为空。"}</Text>}
  </Divided>;
}

/** R32: one principle as a plain-Chinese row with a status badge; the four
 * CORE.md elements (触发/动作/反模式/自检) expand on demand. Zero host rows,
 * so the host card draws one divider per principle (U5). */
function PrincipleRow({ principle, coreMarkdown, theme }: {
  principle: Principle; coreMarkdown: string | null; theme: Theme;
}) {
  const [open, setOpen] = useState(false);
  const card = open ? parsePrincipleCard(coreMarkdown, principle.id) : null;
  const tone = principle.status === "active" ? "success" : principle.status === "probation" ? "warning" : "muted";
  const fontSize = theme.fontSize?.base ?? 14;
  const elements = card ? ([
    ["触发", card.trigger], ["动作", card.action], ["反模式", card.antiPattern], ["自检", card.selfCheck],
  ] as Array<[string, string | null]>).filter((entry): entry is [string, string] => Boolean(entry[1])) : [];
  return <View>
    <FieldRow label={principle.title} hint={domainLabel(principle.domain)} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
        <Pill label={principleStatusLabel(principle.status)} tone={tone} theme={theme} />
        <ActionButton size="sm" label={open ? "收起要点" : "展开要点"} onPress={() => setOpen(!open)} theme={theme} />
      </View>
    </FieldRow>
    {open && <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 6 }}>
      {elements.length ? elements.map(([label, value]) =>
        <Text key={label} style={{ color: theme.colors.foreground, fontSize, lineHeight: Math.round(fontSize * 1.55) }}>
          <Text style={{ fontWeight: "600" }}>{label}：</Text>{value}
        </Text>)
        : <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 }}>
          未从 CORE.md 解析到该原则的要点。
        </Text>}
    </View>}
  </View>;
}

/** R32: candidate summary as the plain-Chinese title; status badge + count +
 * domain as the sub-line; the raw English class and L3 detail stay folded. */
function CandidateRow({ item, theme }: { item: Candidate; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const title = item.summary.trim() || mistakeClassLabel(item.mistakeClass);
  const tone = item.status === "promoted" ? "success" : item.status === "ready" ? "warning" : "muted";
  const fontSize = theme.fontSize?.base ?? 14;
  return <View>
    <FieldRow label={title} hint={"出现 " + item.occurrences + " 次 · " + domainLabel(item.proposedDomain)} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
        <Pill label={candidateStatusLabel(item.status)} tone={tone} theme={theme} />
        <ActionButton size="sm" label={open ? "收起详情" : "展开详情"} onPress={() => setOpen(!open)} theme={theme} />
      </View>
    </FieldRow>
    {open && <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize, lineHeight: Math.round(fontSize * 1.55) }}>
        失误类别：{item.mistakeClass}
      </Text>
      {item.l3RootCause && <Text style={{ color: theme.colors.foreground, fontSize, lineHeight: Math.round(fontSize * 1.55) }}>
        深层根因：{item.l3RootCause}
      </Text>}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize, lineHeight: Math.round(fontSize * 1.55) }}>
        严重度：{item.severity === "high" ? "高" : "一般"}
      </Text>
    </View>}
  </View>;
}

const versionTone = (kind: ChangelogVersion["sections"][number]["kind"]) =>
  kind === "added" ? "success" : kind === "rollback" ? "warning" : "muted";

/** R32: one changelog version as a card: version + date + Chinese type badges
 * + concise bullets. */
function VersionCard({ version, theme }: { version: ChangelogVersion; theme: Theme }) {
  return <SettingsCard>
    <FieldRow label={version.version} hint={version.date ?? undefined} theme={theme}>
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", flexShrink: 0 }}>
        {version.sections.map((section, index) =>
          <Pill key={section.kind + ":" + index} label={section.label} tone={versionTone(section.kind)} theme={theme} />)}
      </View>
    </FieldRow>
    {version.sections.flatMap((section, sectionIndex) => section.bullets.map((bullet, index) =>
      <SettingsRow key={section.kind + ":" + sectionIndex + ":" + index} label={bullet} />))}
  </SettingsCard>;
}

/** R32: the history tab as a version-card timeline — the latest 5 versions are
 * visible, older versions and the raw CHANGELOG full text fold on demand. */
function HistoryTab({ data, theme }: { data: EvolverInspectResult; theme: Theme }) {
  const parsed = parseChangelogVersions(data.changelogMarkdown);
  const [olderOpen, setOlderOpen] = useState(false);
  const recent = parsed.versions.slice(0, 5);
  const older = parsed.versions.slice(5);
  return <SettingsSection title="版本历史">
    {parsed.recognized ? <>
      {recent.map((version) => <VersionCard key={version.version} version={version} theme={theme} />)}
      {older.length > 0 && <SettingsCard>
        <MoreOptions title={"更早的历史版本（" + older.length + "）"} open={olderOpen}
          onToggle={() => setOlderOpen((old) => !old)} theme={theme} />
      </SettingsCard>}
      {olderOpen && older.map((version) => <VersionCard key={version.version} version={version} theme={theme} />)}
    </> : <SettingsCard>
      <SettingsRow label="暂无可解析的版本记录" hint="可展开下方原始更新记录查看。" />
    </SettingsCard>}
    <SettingsCard>
      <Document label="查看原始更新记录（CHANGELOG.md）" markdown={data.changelogMarkdown} theme={theme} />
      <SettingsRow label="可回滚标签" hint={data.rollbackTags.join("、") || "暂无标签"} />
    </SettingsCard>
  </SettingsSection>;
}

export function MethodologyModal({ data, loading, error, theme, onClose, refresh }: {
  data?: EvolverInspectResult; loading: boolean; error?: string | null; theme: Theme; onClose(): void; refresh(): void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("principles");
  return <Modal title={"规则" + (data?.ok && data.version ? " · " + data.version : "")} open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Modal.Content>
      <TabBar compact items={tabs} value={tab} onChange={setTab} theme={theme} />
      {(!data?.ok || error) && <SettingsCard>
        <SettingsRow label={loading ? "读取中…" : "无法读取规则"} error={error ?? data?.error} />
        {!loading && <ActionRow label="重新读取" actionLabel="重试" onPress={refresh} theme={theme} />}
      </SettingsCard>}
      {data?.ok && <>
        {tab === "principles" && <SettingsSection title="核心原则">
          <SettingsCard>
            {(data.manifest?.principles ?? []).map((principle) =>
              <PrincipleRow key={principle.id} principle={principle} coreMarkdown={data.coreMarkdown} theme={theme} />)}
            {!data.manifest?.principles.length && <SettingsRow label="暂无原则条目" />}
            <Document label="CORE.md" markdown={data.coreMarkdown} theme={theme} />
          </SettingsCard>
        </SettingsSection>}
        {tab === "skills" && <SettingsSection title="技能手册">
          <SettingsCard>
            {data.skills.map((skill) => <Document key={skill.path} label={skill.name}
              hint={[skill.description, skill.content === null ? "全文不可用" : ""].filter(Boolean).join(" · ") || undefined}
              path={skill.path} markdown={skill.content} theme={theme} />)}
            {!data.skills.length && <SettingsRow label="暂无技能手册" />}
          </SettingsCard>
        </SettingsSection>}
        {tab === "candidates" && <>
          <SettingsSection title="原则候选">
            <SettingsCard>
              {data.candidates.map((item) => <CandidateRow key={item.mistakeClass} item={item} theme={theme} />)}
              {!data.candidates.length && <SettingsRow label="暂无原则候选" />}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="工程加固建议">
            <SettingsCard>
              {data.hardenSuggestions.map((item) => <SettingsRow key={item.id}
                label={item.title + " · " + hardenMechanismLabel(item.mechanism)} hint={item.description} />)}
              {!data.hardenSuggestions.length && <SettingsRow label="暂无加固建议" />}
            </SettingsCard>
          </SettingsSection>
        </>}
        {tab === "history" && <HistoryTab data={data} theme={theme} />}
      </>}
    </Modal.Content>
  </Modal>;
}
