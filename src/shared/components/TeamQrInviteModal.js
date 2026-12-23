import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  Share,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'qrcode';
import Svg, { Path, Rect } from 'react-native-svg';
import { teamService } from '../../services/teamService.js';

const EXPIRY_OPTIONS = [
  { label: '24 Hours', hours: 24 },
  { label: '7 Days', hours: 168 },
];

const USAGE_OPTIONS = [
  { label: '1 Player (Single-use)', maxUses: 1 },
  { label: '15 Players (Squad)', maxUses: 15 },
];

const ROLE_OPTIONS = ['Player', 'Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper'];

function buildQrSvgPath(value) {
  if (!value) return null;
  try {
    const qr = QRCode.create(String(value), { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const data = qr.modules.data;
    const quietZone = 2;
    const parts = [];

    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (data[r * size + c]) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }

    return {
      viewBoxSize: size + quietZone * 2,
      path: parts.join(''),
    };
  } catch {
    return null;
  }
}

function formatExpiryLabel(iso) {
  if (!iso) return '24 hours';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function TeamQrInviteModal({ visible, team, onClose }) {
  const teamId = team?.id || null;
  const teamName = team?.name || 'Team';

  const [expiresInHours, setExpiresInHours] = useState(24);
  const [maxUses, setMaxUses] = useState(15);
  const [intendedRole, setIntendedRole] = useState('Player');

  const [activeInvite, setActiveInvite] = useState(null);
  const [invitesHistory, setInvitesHistory] = useState([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [revokingInviteId, setRevokingInviteId] = useState(null);
  const [isRevokingAll, setIsRevokingAll] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [copiedTarget, setCopiedTarget] = useState('');

  // Reset all stale invite data whenever switching teams or closing modal
  useEffect(() => {
    setActiveInvite(null);
    setInvitesHistory([]);
    setErrorMessage('');
    setCopiedTarget('');
    setIsGenerating(false);
    setRevokingInviteId(null);
    setIsRevokingAll(false);

    if (!visible || !teamId) return;

    let cancelled = false;
    (async () => {
      setIsLoadingHistory(true);
      try {
        const list = await teamService.listTeamInvites(teamId);
        if (!cancelled) {
          setInvitesHistory(Array.isArray(list) ? list : []);
        }
      } catch {
        if (!cancelled) setInvitesHistory([]);
      } finally {
        if (!cancelled) setIsLoadingHistory(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, teamId]);

  const qrMatrix = useMemo(
    () => (activeInvite?.inviteUrl ? buildQrSvgPath(activeInvite.inviteUrl) : null),
    [activeInvite?.inviteUrl]
  );

  const refreshHistory = async () => {
    if (!teamId) return;
    const list = await teamService.listTeamInvites(teamId);
    setInvitesHistory(Array.isArray(list) ? list : []);
  };

  const handleGenerateInvite = async () => {
    if (!teamId || isGenerating || isRevokingAll) return;

    setIsGenerating(true);
    setErrorMessage('');
    setCopiedTarget('');

    try {
      const res = await teamService.createTeamInvite(teamId, {
        inviteType: 'qr',
        maxUses,
        expiresInHours,
        intendedRole,
        includeShortCode: true,
      });

      if (!res.success || !res.invite) {
        setErrorMessage(res.error || 'Unable to generate team invite.');
        return;
      }

      setActiveInvite(res.invite);
      await refreshHistory();
    } catch (err) {
      setErrorMessage(err?.message || 'Network error while generating invite.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopy = async (text, targetKey) => {
    if (!text) return;
    try {
      await Clipboard.setStringAsync(String(text));
      setCopiedTarget(targetKey);
      setTimeout(() => {
        setCopiedTarget((prev) => (prev === targetKey ? '' : prev));
      }, 2000);
    } catch {
      Alert.alert('Copy Unavailable', 'Please copy manually from the screen.');
    }
  };

  const handleShareInvite = async () => {
    if (!activeInvite?.inviteUrl) return;
    try {
      const codeLine = activeInvite.shortCode ? `\nInvite Code: ${activeInvite.shortCode}` : '';
      await Share.share({
        title: `Join ${teamName} on Ezkora`,
        message: `Join my cricket team "${teamName}" on Ezkora!\nScan or open link: ${activeInvite.inviteUrl}${codeLine}`,
        url: activeInvite.inviteUrl,
      });
    } catch (err) {
      setErrorMessage(err?.message || 'Unable to open share dialog.');
    }
  };

  const handleRevokeInvite = async (inviteId) => {
    if (!inviteId || revokingInviteId || isRevokingAll) return;
    setRevokingInviteId(inviteId);
    setErrorMessage('');
    try {
      const res = await teamService.revokeTeamInvite(inviteId);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to revoke invite.');
        return;
      }
      if (activeInvite?.inviteId === inviteId) {
        setActiveInvite(null);
      }
      await refreshHistory();
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleRevokeAll = () => {
    if (!teamId || isRevokingAll || isGenerating) return;
    Alert.alert(
      'Revoke All Active Invites',
      `Every active QR code, link, and invite code for "${teamName}" will stop working immediately.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke All',
          style: 'destructive',
          onPress: async () => {
            setIsRevokingAll(true);
            setErrorMessage('');
            try {
              const res = await teamService.revokeAllTeamInvites(teamId);
              if (!res.success) {
                setErrorMessage(res.error || 'Failed to revoke invites.');
                return;
              }
              setActiveInvite(null);
              await refreshHistory();
            } finally {
              setIsRevokingAll(false);
            }
          },
        },
      ]
    );
  };

  const activeInvitesCount = invitesHistory.filter((i) => i.status === 'active').length;

  return (
    <Modal visible={Boolean(visible)} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-black/85 justify-end sm:justify-center sm:px-4">
        <View className="bg-[#121212] border border-[#222222] rounded-t-3xl sm:rounded-3xl p-5 max-h-[90%] w-full sm:max-w-md sm:self-center">
          {/* Header */}
          <View className="flex-row items-center justify-between mb-3">
            <View className="flex-row items-center flex-1 mr-2">
              <View className="w-9 h-9 rounded-full bg-[#23c55e]/15 border border-[#23c55e]/40 items-center justify-center mr-2.5">
                <MaterialCommunityIcons name="qrcode" size={20} color="#23c55e" />
              </View>
              <View className="flex-1">
                <Text className="text-white text-base font-bold" numberOfLines={1}>
                  Team QR &amp; Invite Link
                </Text>
                <Text className="text-[#888888] text-xs" numberOfLines={1}>
                  {teamName}
                </Text>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} className="p-1.5">
              <Feather name="x" size={20} color="#888888" />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerClassName="pb-4">
            {/* Error Banner */}
            {Boolean(errorMessage) && (
              <View className="bg-[#2a1a1a] border border-[#ef4444]/40 rounded-xl p-3 mb-3 flex-row items-start">
                <Feather name="alert-circle" size={16} color="#ef4444" style={{ marginTop: 1 }} />
                <Text className="text-[#ef4444] text-xs ml-2 flex-1 leading-4">
                  {errorMessage}
                </Text>
              </View>
            )}

            {/* Invite Options */}
            <View className="bg-[#161616] border border-[#222222] rounded-2xl p-3.5 mb-3">
              <Text className="text-[#888888] text-[10px] font-bold uppercase tracking-wider mb-2">
                Usage Limit
              </Text>
              <View className="flex-row gap-2 mb-3">
                {USAGE_OPTIONS.map((opt) => {
                  const selected = maxUses === opt.maxUses;
                  return (
                    <TouchableOpacity
                      key={opt.maxUses}
                      disabled={isGenerating}
                      onPress={() => setMaxUses(opt.maxUses)}
                      className={`flex-1 py-2 px-2.5 rounded-xl border items-center ${
                        selected
                          ? 'bg-[#23c55e]/15 border-[#23c55e]'
                          : 'bg-[#111111] border-[#262626]'
                      }`}
                    >
                      <Text
                        className={`text-[11px] font-bold ${
                          selected ? 'text-[#23c55e]' : 'text-[#aaaaaa]'
                        }`}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text className="text-[#888888] text-[10px] font-bold uppercase tracking-wider mb-2">
                Expires After
              </Text>
              <View className="flex-row gap-2 mb-3">
                {EXPIRY_OPTIONS.map((opt) => {
                  const selected = expiresInHours === opt.hours;
                  return (
                    <TouchableOpacity
                      key={opt.hours}
                      disabled={isGenerating}
                      onPress={() => setExpiresInHours(opt.hours)}
                      className={`flex-1 py-2 px-2.5 rounded-xl border items-center ${
                        selected
                          ? 'bg-[#23c55e]/15 border-[#23c55e]'
                          : 'bg-[#111111] border-[#262626]'
                      }`}
                    >
                      <Text
                        className={`text-[11px] font-bold ${
                          selected ? 'text-[#23c55e]' : 'text-[#aaaaaa]'
                        }`}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text className="text-[#888888] text-[10px] font-bold uppercase tracking-wider mb-2">
                Assigned Squad Role
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1.5">
                {ROLE_OPTIONS.map((role) => {
                  const selected = intendedRole === role;
                  return (
                    <TouchableOpacity
                      key={role}
                      disabled={isGenerating}
                      onPress={() => setIntendedRole(role)}
                      className={`px-3 py-1.5 rounded-full border ${
                        selected
                          ? 'bg-[#23c55e]/15 border-[#23c55e]'
                          : 'bg-[#111111] border-[#262626]'
                      }`}
                    >
                      <Text
                        className={`text-[11px] font-semibold ${
                          selected ? 'text-[#23c55e]' : 'text-[#aaaaaa]'
                        }`}
                      >
                        {role}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <TouchableOpacity
                onPress={handleGenerateInvite}
                disabled={isGenerating || isRevokingAll}
                className={`mt-3.5 py-3 rounded-xl items-center justify-center flex-row ${
                  isGenerating ? 'bg-[#23c55e]/60' : 'bg-[#23c55e]'
                }`}
              >
                {isGenerating ? (
                  <>
                    <ActivityIndicator size="small" color="#0a0a0a" />
                    <Text className="text-black text-xs font-bold ml-2">Generating Secure Invite...</Text>
                  </>
                ) : (
                  <>
                    <MaterialCommunityIcons name="qrcode-plus" size={17} color="#0a0a0a" />
                    <Text className="text-black text-xs font-bold ml-1.5">
                      {activeInvite ? 'Generate New QR & Code' : 'Generate QR & Invite Link'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>

            {/* Generated Invite Card (QR + Short Code + Link belong to same invite) */}
            {Boolean(activeInvite) && (
              <View className="bg-[#161616] border border-[#23c55e]/50 rounded-2xl p-4 mb-3 items-center">
                <Text className="text-[#23c55e] text-[11px] font-bold uppercase tracking-wider mb-2">
                  Scan on Website or Share Code
                </Text>

                {Boolean(qrMatrix) && (
                  <View className="bg-white p-3 rounded-2xl mb-3">
                    <Svg
                      width={184}
                      height={184}
                      viewBox={`0 0 ${qrMatrix.viewBoxSize} ${qrMatrix.viewBoxSize}`}
                    >
                      <Rect
                        x="0"
                        y="0"
                        width={qrMatrix.viewBoxSize}
                        height={qrMatrix.viewBoxSize}
                        fill="#ffffff"
                      />
                      <Path d={qrMatrix.path} fill="#0a0a0a" />
                    </Svg>
                  </View>
                )}

                {Boolean(activeInvite.shortCode) && (
                  <View className="w-full bg-[#111111] border border-[#262626] rounded-xl px-3.5 py-2.5 flex-row items-center justify-between mb-2.5">
                    <View>
                      <Text className="text-[#888888] text-[10px] font-bold uppercase">
                        Team Code
                      </Text>
                      <Text className="text-white text-lg font-extrabold tracking-widest mt-0.5">
                        {activeInvite.shortCode}
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => handleCopy(activeInvite.shortCode, 'code')}
                      className="bg-[#1c2920] border border-[#23c55e]/50 px-3 py-1.5 rounded-lg flex-row items-center"
                    >
                      <Feather
                        name={copiedTarget === 'code' ? 'check' : 'copy'}
                        size={13}
                        color="#23c55e"
                      />
                      <Text className="text-[#23c55e] text-[11px] font-bold ml-1.5">
                        {copiedTarget === 'code' ? 'Copied' : 'Copy Code'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View className="w-full flex-row gap-2 mb-2">
                  <TouchableOpacity
                    onPress={() => handleCopy(activeInvite.inviteUrl, 'link')}
                    className="flex-1 bg-[#1a1a1a] border border-[#2c2c2c] py-2.5 rounded-xl flex-row items-center justify-center"
                  >
                    <Feather
                      name={copiedTarget === 'link' ? 'check' : 'link'}
                      size={14}
                      color="#23c55e"
                    />
                    <Text className="text-white text-xs font-bold ml-1.5">
                      {copiedTarget === 'link' ? 'Link Copied' : 'Copy Link'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleShareInvite}
                    className="flex-1 bg-[#1c2920] border border-[#23c55e] py-2.5 rounded-xl flex-row items-center justify-center"
                  >
                    <Feather name="share-2" size={14} color="#23c55e" />
                    <Text className="text-[#23c55e] text-xs font-bold ml-1.5">Share Link</Text>
                  </TouchableOpacity>
                </View>

                <Text className="text-[#888888] text-[10px] text-center">
                  {`Role: ${activeInvite.intendedRole} • Max ${activeInvite.maxUses} use${
                    activeInvite.maxUses === 1 ? '' : 's'
                  } • Expires ${formatExpiryLabel(activeInvite.expiresAt)}`}
                </Text>
              </View>
            )}

            {/* Active / Recent Invites Audit List */}
            <View className="bg-[#161616] border border-[#222222] rounded-2xl p-3.5">
              <View className="flex-row items-center justify-between mb-2">
                <Text className="text-white text-xs font-bold">
                  {`Recent Invites (${invitesHistory.length})`}
                </Text>
                {activeInvitesCount > 0 && (
                  <TouchableOpacity
                    onPress={handleRevokeAll}
                    disabled={isRevokingAll}
                    className="px-2.5 py-1 rounded-lg bg-[#2a1a1a] border border-[#ef4444]/40"
                  >
                    <Text className="text-[#ef4444] text-[10px] font-bold">
                      {isRevokingAll ? 'Revoking...' : 'Revoke All Active'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              {isLoadingHistory ? (
                <View className="py-4 items-center">
                  <ActivityIndicator size="small" color="#23c55e" />
                </View>
              ) : invitesHistory.length === 0 ? (
                <Text className="text-[#777777] text-[11px] py-2 text-center">
                  No invites generated for this team yet.
                </Text>
              ) : (
                invitesHistory.slice(0, 6).map((inv, idx) => {
                  const isActive = inv.status === 'active';
                  const isBusy = revokingInviteId === inv.id;
                  return (
                    <View
                      key={inv.id}
                      className={`flex-row items-center justify-between py-2 ${
                        idx !== Math.min(invitesHistory.length, 6) - 1
                          ? 'border-b border-[#222222]'
                          : ''
                      }`}
                    >
                      <View className="flex-1 mr-2">
                        <Text className="text-white text-xs font-semibold">
                          {`${inv.intendedRole} • ${inv.useCount}/${inv.maxUses} used`}
                        </Text>
                        <Text className="text-[#888888] text-[10px] mt-0.5">
                          {`${inv.status.toUpperCase()} • Expires ${formatExpiryLabel(inv.expiresAt)}`}
                        </Text>
                      </View>
                      {isActive ? (
                        <TouchableOpacity
                          onPress={() => handleRevokeInvite(inv.id)}
                          disabled={isBusy || isRevokingAll}
                          className="px-2.5 py-1 rounded-lg bg-[#2a1a1a] border border-[#ef4444]/40"
                        >
                          <Text className="text-[#ef4444] text-[10px] font-bold">
                            {isBusy ? '...' : 'Revoke'}
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <View className="px-2 py-0.5 rounded bg-[#1f1f1f]">
                          <Text className="text-[#888888] text-[10px] font-bold uppercase">
                            {inv.status}
                          </Text>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
