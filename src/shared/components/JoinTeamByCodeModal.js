import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { teamService } from '../../services/teamService.js';

function formatExpiryShort(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function JoinTeamByCodeModal({ visible, onClose, onJoined }) {
  const [inviteInput, setInviteInput] = useState('');
  const [preview, setPreview] = useState(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    if (!visible) {
      setInviteInput('');
      setPreview(null);
      setIsPreviewing(false);
      setIsJoining(false);
      setErrorMessage('');
    }
  }, [visible]);

  const handlePreview = async () => {
    const clean = inviteInput.trim();
    if (!clean) {
      setErrorMessage('Enter an 8-character team code or paste an invite link.');
      return;
    }
    if (isPreviewing || isJoining) return;

    setIsPreviewing(true);
    setErrorMessage('');
    setPreview(null);

    try {
      const res = await teamService.previewTeamInvite(clean);
      if (!res.success || !res.preview) {
        setErrorMessage(res.error || 'Could not validate this team invite.');
        return;
      }
      setPreview(res.preview);
    } catch (err) {
      setErrorMessage(err?.message || 'Network error while verifying team code.');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleConfirmJoin = async () => {
    if (!preview || isJoining || isPreviewing) return;

    setIsJoining(true);
    setErrorMessage('');

    try {
      const res = await teamService.joinTeamWithInvite(
        preview.tokenOrCode || inviteInput.trim(),
        preview.teamId || null
      );

      if (!res.success) {
        setErrorMessage(res.error || 'Unable to join team right now.');
        return;
      }

      const joinedTeamName = res.result?.teamName || preview.teamName || 'Team';
      const alreadyMember = Boolean(res.result?.alreadyMember);
      onClose?.();
      onJoined?.(res.result);

      Alert.alert(
        alreadyMember ? 'Already in Squad' : 'Joined Team',
        alreadyMember
          ? `You are already an accepted member of ${joinedTeamName}.`
          : `You have joined ${joinedTeamName} as ${res.result?.role || preview.intendedRole || 'Player'}.`
      );
    } catch (err) {
      setErrorMessage(err?.message || 'Network error while joining team.');
    } finally {
      setIsJoining(false);
    }
  };

  const previewInitials = (preview?.shortName || preview?.teamName || 'TM')
    .slice(0, 2)
    .toUpperCase();

  return (
    <Modal visible={Boolean(visible)} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 bg-black/80 justify-center items-center px-4">
        <View className="bg-[#121212] border border-[#222222] rounded-2xl p-5 w-full max-w-sm">
          {/* Header */}
          <View className="flex-row items-center justify-between mb-1">
            <View className="flex-row items-center">
              <MaterialCommunityIcons name="ticket-account" size={20} color="#23c55e" />
              <Text className="text-white text-base font-bold ml-2">Join Team via Code</Text>
            </View>
            <TouchableOpacity onPress={onClose} className="p-1">
              <Feather name="x" size={20} color="#888888" />
            </TouchableOpacity>
          </View>
          <Text className="text-[#888888] text-xs mb-4">
            Enter your captain&apos;s team code or paste a team invite link.
          </Text>

          {/* Code / URL Input */}
          <Text className="text-white text-xs font-bold mb-1.5">Invite Code or Link</Text>
          <View className="flex-row items-center bg-[#181818] border border-[#2e2e2e] rounded-xl px-3 mb-3">
            <Feather name="key" size={15} color="#888888" />
            <TextInput
              value={inviteInput}
              onChangeText={(txt) => {
                setInviteInput(txt);
                setErrorMessage('');
                if (preview) setPreview(null);
              }}
              placeholder="e.g. 8K4M9Q2X or paste invite link"
              placeholderTextColor="#666666"
              autoCapitalize="characters"
              autoCorrect={false}
              className="flex-1 text-white text-sm py-2.5 ml-2"
            />
            {inviteInput.length > 0 && (
              <TouchableOpacity
                onPress={() => {
                  setInviteInput('');
                  setPreview(null);
                  setErrorMessage('');
                }}
              >
                <Feather name="x-circle" size={16} color="#888888" />
              </TouchableOpacity>
            )}
          </View>

          {/* Verify Code Button */}
          <TouchableOpacity
            onPress={handlePreview}
            disabled={isPreviewing || isJoining}
            className={`py-2.5 rounded-xl items-center justify-center flex-row border mb-3 ${
              isPreviewing
                ? 'bg-[#1c2920]/60 border-[#23c55e]/40'
                : 'bg-[#1c2920] border-[#23c55e]'
            }`}
          >
            {isPreviewing ? (
              <>
                <ActivityIndicator size="small" color="#23c55e" />
                <Text className="text-[#23c55e] text-xs font-bold ml-2">Verifying Code...</Text>
              </>
            ) : (
              <Text className="text-[#23c55e] text-xs font-bold">Verify &amp; Preview Team</Text>
            )}
          </TouchableOpacity>

          {/* Error Banner */}
          {Boolean(errorMessage) && (
            <View className="bg-[#2a1a1a] border border-[#ef4444]/40 rounded-xl p-3 mb-3 flex-row items-start">
              <Feather name="alert-circle" size={15} color="#ef4444" style={{ marginTop: 1 }} />
              <Text className="text-[#ef4444] text-xs ml-2 flex-1 leading-4">{errorMessage}</Text>
            </View>
          )}

          {/* Team Preview Card */}
          {Boolean(preview) && (
            <View className="bg-[#161616] border border-[#23c55e] rounded-xl p-3.5 mb-3">
              <View className="flex-row items-center mb-3">
                {Boolean(preview.logoUrl) ? (
                  <Image
                    source={{ uri: preview.logoUrl }}
                    className="w-11 h-11 rounded-full bg-[#222222] mr-3"
                  />
                ) : (
                  <View className="w-11 h-11 rounded-full bg-[#1a1a1a] border border-[#23c55e]/40 items-center justify-center mr-3">
                    <Text className="text-[#23c55e] text-sm font-bold">{previewInitials}</Text>
                  </View>
                )}

                <View className="flex-1">
                  <Text className="text-white text-sm font-bold" numberOfLines={1}>
                    {preview.teamName || 'Team'}
                  </Text>
                  <Text className="text-[#888888] text-[11px] mt-0.5" numberOfLines={1}>
                    {`${preview.location || 'Local Ground'} • ${preview.memberCount ?? 0} Player${
                      preview.memberCount === 1 ? '' : 's'
                    }`}
                  </Text>
                </View>
              </View>

              <View className="flex-row items-center justify-between bg-[#111111] rounded-lg px-2.5 py-2 mb-3">
                <Text className="text-[#23c55e] text-[11px] font-semibold">
                  {`Role: ${preview.intendedRole || 'Player'}`}
                </Text>
                {Boolean(preview.expiresAt) && (
                  <Text className="text-[#888888] text-[10px]">
                    {`Expires ${formatExpiryShort(preview.expiresAt)}`}
                  </Text>
                )}
              </View>

              <TouchableOpacity
                onPress={handleConfirmJoin}
                disabled={isJoining || isPreviewing}
                className={`py-2.5 rounded-xl items-center justify-center flex-row ${
                  isJoining ? 'bg-[#23c55e]/60' : 'bg-[#23c55e]'
                }`}
              >
                {isJoining ? (
                  <>
                    <ActivityIndicator size="small" color="#0a0a0a" />
                    <Text className="text-black text-xs font-bold ml-2">Joining Team...</Text>
                  </>
                ) : (
                  <Text className="text-black text-xs font-bold">
                    {preview.alreadyMember ? 'Already a Member (Open)' : 'Confirm & Join Team'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}

          <TouchableOpacity
            onPress={onClose}
            className="py-2 items-center rounded-xl bg-[#1a1a1a] border border-[#2a2a2a]"
          >
            <Text className="text-[#aaaaaa] text-xs font-semibold">Close</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
