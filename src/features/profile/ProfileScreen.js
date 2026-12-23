import React, { useState, useEffect, useMemo } from 'react';
import { View, Text, ScrollView, TouchableOpacity, Image, Modal, Alert, ActivityIndicator, TextInput, KeyboardAvoidingView, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather, MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import AsyncStorageRaw from '@react-native-async-storage/async-storage';
const AsyncStorage = AsyncStorageRaw?.default || AsyncStorageRaw;
import { useAuthStore } from '../../state/stores/authStore';
import { getUserById, updateUserProfile } from '../../state/repositories/userRepository';
import { isSupabaseConfigured } from '../../api/supabase';
import { signOut as supabaseSignOut } from '../../api/authApi';
import { getProfileById, isUuid, upsertProfile } from '../../api/profileApi';
import { useMatches } from '../../state/context/MatchContext';
import { calculatePlayerStats } from '../../services/playerStatsService';
import { teamService } from '../../services/teamService';

const theme = {
  bg: '#0a0a0a',
  card: '#121212',
  cardLight: '#1a1a1a',
  primary: '#23c55e',
  primaryDark: 'rgba(35, 197, 94, 0.15)',
  text: '#ffffff',
  subText: '#888888',
  border: '#222222',
  danger: '#e74c3c',
  dangerDark: 'rgba(231, 76, 60, 0.15)',
};

const POSTS_FEED = [
  { id: 'p1', text: "Big match tonight! 💪\nLet's go team! 🦅🔥", time: '2h', image: 'https://images.unsplash.com/photo-1540747913346-19e32dc3e97e?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&q=80', likes: 128, comments: 24, shares: 12 },
  { id: 'p2', text: "Happy to contribute to the team's win today. 🙌\nGood team effort all around! 💚", time: '1d', isPerformance: true, likes: 96, comments: 18, shares: 8 },
  { id: 'p3', text: "Great practice session today!\nAlways working to get better. 🏏", time: '3d', images: [
    'https://images.unsplash.com/photo-1593341646782-e0b495cff86d?ixlib=rb-4.0.3&auto=format&fit=crop&w=400&q=80',
    'https://images.unsplash.com/photo-1531415074968-036ba1b575da?ixlib=rb-4.0.3&auto=format&fit=crop&w=400&q=80',
    'https://images.unsplash.com/photo-1624526267942-ab0f0b7148eb?ixlib=rb-4.0.3&auto=format&fit=crop&w=400&q=80'
  ], likes: 78, comments: 14, shares: 6 }
];

export default function ProfileScreen({ route }) {
  const navigation = useNavigation();
  
  // 1. Connect to Auth Store
  const accountData = useAuthStore((state) => state.accountData);
  const sportProfiles = useAuthStore((state) => state.sportProfiles);
  const activeSport = useAuthStore((state) => state.activeSport);
  const updateAccountData = useAuthStore((state) => state.updateAccountData);
  const updateActiveSportProfile = useAuthStore((state) => state.updateActiveSportProfile);
  const logout = useAuthStore((state) => state.logout);

  // Authenticated user unique ID vs Profile owner unique ID (Requirement 3: strictly compare IDs)
  const currentUserId = accountData?.id;
  const profileOwnerId = route?.params?.userId || route?.params?.id || route?.params?.profileOwnerId || currentUserId;
  const isOwnProfile = Boolean(currentUserId && profileOwnerId && currentUserId === profileOwnerId);

  // 2. Component State
  const [profileData, setProfileData] = useState(null);
  const [userTeams, setUserTeams] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('Overview');
  const TABS = ['Overview', 'Stats', 'Matches', 'Posts'];
  const MATCH_FILTERS = ['All', 'T20', 'ODI', 'T10', 'Turf', 'College'];
  const [activeMatchFilter, setActiveMatchFilter] = useState('All');

  // Modals state
  const [showMenuModal, setShowMenuModal] = useState(false);
  const [showLogoutConfirmModal, setShowLogoutConfirmModal] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Edit Profile Modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editRole, setEditRole] = useState('Batsman');
  const [editBatting, setEditBatting] = useState('Right-Handed');
  const [editBowling, setEditBowling] = useState('None');
  const [editExperience, setEditExperience] = useState('Club');
  const [editTeam, setEditTeam] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const { matches = [] } = useMatches() || {};

  // Fetch real profile on mount or user change
  useEffect(() => {
    let isMounted = true;
    async function loadUserProfile() {
      const targetId = profileOwnerId;
      if (!targetId) {
        setIsLoading(false);
        return;
      }
      try {
        const stored =
          isSupabaseConfigured() && isUuid(targetId)
            ? await getProfileById(targetId)
            : await getUserById(targetId);
        if (isMounted) {
          if (stored) {
            setProfileData(stored);
          }
          setIsLoading(false);
        }
        try {
          const allTeams = await teamService.getTeams();
          const joined = (allTeams || []).filter(
            (t) =>
              t.ownerId === targetId ||
              t.captainId === targetId ||
              (t.members || []).some(
                (m) => (m.playerId === targetId || m.id === targetId) && (m.status || 'accepted') === 'accepted'
              )
          );
          if (isMounted) setUserTeams(joined);
        } catch (e) {}
      } catch (err) {
        console.error('Failed to load profile from repository:', err);
        if (isMounted) setIsLoading(false);
      }
    }
    loadUserProfile();
    return () => { isMounted = false; };
  }, [profileOwnerId]);

  // Derived Effective User Profile from single source of truth
  const effectiveAccount = isOwnProfile
    ? { ...profileData?.account, ...accountData }
    : (profileData?.account || accountData);

  const effectiveProfiles = isOwnProfile
    ? ((sportProfiles && sportProfiles.length > 0) ? sportProfiles : (profileData?.sportProfiles || []))
    : (profileData?.sportProfiles || []);
  const activeProfile = effectiveProfiles.find(p => p.sport === (activeSport || 'Cricket')) || effectiveProfiles[0] || {};

  const name = effectiveAccount?.name || effectiveAccount?.fullName || 'Cricket Player';
  const rawUsername = (effectiveAccount?.username || 'player').replace(/^@/, '');
  const username = `@${rawUsername}`;
  const location = effectiveAccount?.location || activeProfile?.location || '';
  const role = activeProfile?.role || 'Batsman';
  const batting = activeProfile?.battingStyle || activeProfile?.batting || 'Right-Handed';
  const bowling = activeProfile?.bowlingStyle || activeProfile?.bowling || 'None';
  const experience = Array.isArray(activeProfile?.experience)
    ? activeProfile.experience.join(' • ')
    : (activeProfile?.experience || 'Not specified');
  const avatar = effectiveAccount?.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=1e3a29&color=23c55e`;
  const followers = effectiveAccount?.followers ?? 0;
  const following = effectiveAccount?.following ?? 0;
  const posts = effectiveAccount?.posts ?? 0;

  // 3. Connect to Matches & Compute Real Statistics from Actual Matches
  const playerStats = useMemo(() => {
    return calculatePlayerStats(matches, profileOwnerId, {
      formatFilter: activeMatchFilter,
      playerName: name,
    });
  }, [matches, profileOwnerId, activeMatchFilter, name]);

  const {
    batting: battingStats,
    bowling: bowlingStats,
    fielding: fieldingStats,
    matchSummary,
    recentPerformance,
    formData,
    matchHistory,
    achievements,
    tournaments,
    teams: derivedTeams,
  } = playerStats;

  const primaryTeam = activeProfile?.primaryTeam
    || (userTeams && userTeams.length > 0 ? userTeams[0].name : '')
    || (activeProfile?.teams && activeProfile.teams.length > 0 ? activeProfile.teams[0].name : '')
    || (derivedTeams && derivedTeams.length > 0 ? derivedTeams[0].name : '');
  const teams = (userTeams && userTeams.length > 0)
    ? userTeams
    : (activeProfile?.teams && activeProfile.teams.length > 0)
    ? activeProfile.teams
    : (derivedTeams && derivedTeams.length > 0 ? derivedTeams : []);

  // Logout handler
  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // 1. Sign out of Supabase Auth if configured
      if (isSupabaseConfigured()) {
        await supabaseSignOut();
      }

      // 2. Wipe session from Zustand auth store
      logout();

      // 3. Clear active session in AsyncStorage
      await AsyncStorage.removeItem('sports-app-auth');

      // 3. Close modals
      setShowLogoutConfirmModal(false);
      setShowMenuModal(false);
      setIsLoggingOut(false);
    } catch (error) {
      console.error('Logout error:', error);
      setIsLoggingOut(false);
      Alert.alert('Error', 'Unable to logout. Please try again.');
    }
  };

  // Open Edit Profile modal with current values
  const handleOpenEditModal = () => {
    setShowMenuModal(false);
    setEditName(name);
    setEditUsername(rawUsername);
    setEditLocation(location);
    setEditRole(role);
    setEditBatting(batting);
    setEditBowling(bowling);
    setEditExperience(experience);
    setEditTeam(primaryTeam);
    setShowEditModal(true);
  };

  // Save edited profile
  const handleSaveProfile = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const updatedAccount = {
        name: editName.trim() || name,
        username: editUsername.trim().replace(/^@/, '') || rawUsername,
        location: editLocation.trim(),
        avatar: `https://ui-avatars.com/api/?name=${encodeURIComponent(editName.trim() || name)}&background=1e3a29&color=23c55e`,
      };

      const updatedSportProfile = {
        role: editRole,
        battingStyle: editBatting,
        bowlingStyle: editBowling,
        experience: editExperience,
        primaryTeam: editTeam.trim() || primaryTeam,
      };

      // 1. Persist to Supabase (when UUID + configured) or local repository
      if (effectiveAccount?.id) {
        if (isSupabaseConfigured() && isUuid(effectiveAccount.id)) {
          await upsertProfile(effectiveAccount.id, {
            name: updatedAccount.name,
            username: updatedAccount.username,
            location: updatedAccount.location,
            avatar: updatedAccount.avatar,
            role: updatedSportProfile.role,
            battingStyle: updatedSportProfile.battingStyle,
            bowlingStyle: updatedSportProfile.bowlingStyle,
            experience: updatedSportProfile.experience,
          });
        } else {
          await updateUserProfile(effectiveAccount.id, updatedAccount, updatedSportProfile);
        }
      }

      // 2. Update Zustand store
      updateAccountData(updatedAccount);
      updateActiveSportProfile(updatedSportProfile);

      // 3. Update local state
      setProfileData(prev => ({
        ...prev,
        account: { ...prev?.account, ...updatedAccount },
        sportProfiles: (prev?.sportProfiles || []).map(p =>
          p.sport === (activeSport || 'Cricket') ? { ...p, ...updatedSportProfile } : p
        ),
      }));

      setShowEditModal(false);
    } catch (err) {
      console.error('Error saving profile changes:', err);
      Alert.alert('Error', 'Unable to save profile changes.');
    } finally {
      setIsSaving(false);
    }
  };

  // ==========================================
  // LOADING & EMPTY STATES (Per Sections 18 & 19)
  // ==========================================
  if (isLoading && !accountData) {
    return (
      <SafeAreaView className="flex-1 bg-[#0a0a0a] justify-center items-center">
        <ActivityIndicator size="large" color="#23c55e" />
        <Text className="text-[#888888] text-sm mt-3 font-medium">Loading profile...</Text>
      </SafeAreaView>
    );
  }

  if (!effectiveAccount?.id && !accountData?.id) {
    return (
      <SafeAreaView className="flex-1 bg-[#0a0a0a] justify-center items-center px-6">
        <View className="w-16 h-16 rounded-full bg-[#1a1a1a] border border-[#222222] justify-center items-center mb-4">
          <Feather name="alert-circle" size={32} color="#23c55e" />
        </View>
        <Text className="text-white text-lg font-bold mb-2">No Profile Found</Text>
        <Text className="text-[#888888] text-sm text-center mb-6">Please log in to view your profile.</Text>
        <TouchableOpacity
          onPress={() => logout()}
          className="bg-[#23c55e] px-6 py-3 rounded-xl"
        >
          <Text className="text-black font-bold">Go to Sign In</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  // ==========================================
  // SHARED HEADER & INFO
  // ==========================================
  const renderProfileHeader = () => (
    <View className="px-4 pt-2">
      
      {/* Top Nav */}
      <View className="flex-row justify-between items-center mb-5">
        <TouchableOpacity
          onPress={() => {
            if (route?.params?.returnDestination === 'TournamentDetail' && route?.params?.tournamentId) {
              navigation.navigate('TournamentDetail', {
                tournamentId: route.params.tournamentId,
                initialTab: route.params.initialTab || 'TEAMS',
              });
            } else if (route?.params?.returnDestination === 'TeamDetail' && route?.params?.teamId) {
              navigation.navigate('TeamDetail', {
                teamId: route.params.teamId,
              });
            } else {
              navigation.goBack();
            }
          }}
        >
          <Feather name="chevron-left" size={28} color={theme.text} />
        </TouchableOpacity>
        <Text className="text-white text-base font-bold">Profile</Text>
        <View className="flex-row items-center">
          <TouchableOpacity style={{ marginRight: 16 }}>
            <Feather name="share-2" size={22} color={theme.text} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setShowMenuModal(true)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Feather name="more-horizontal" size={24} color={theme.text} />
          </TouchableOpacity>
        </View>
      </View>


      {/* Profile Info */}
      <View className="flex-row items-center mb-5">
        <View className="w-[90px] h-[90px] rounded-full border-2 border-[#23c55e] p-0.5 mr-4 bg-[#121212] overflow-hidden">
          <Image source={{ uri: avatar }} className="w-full h-full rounded-full" />
        </View>
        <View className="flex-1">
          <View className="flex-row items-center">
            <Text className="text-white text-xl font-bold">{name}</Text>
            <MaterialCommunityIcons name="check-decagram" size={18} color={theme.primary} style={{ marginLeft: 4 }} />
          </View>
          <View className="flex-row items-center flex-wrap mt-0.5 mb-1">
            <Text className="text-[#888888] text-[13px] mr-2">{username}</Text>
            {Boolean(effectiveAccount?.playerUid || profileData?.playerUid) && (
              <View className="bg-[#1a1a1a] border border-[#23c55e]/50 px-2 py-0.5 rounded-full">
                <Text className="text-[#23c55e] text-[10px] font-bold tracking-wider">
                  UID: {effectiveAccount?.playerUid || profileData?.playerUid}
                </Text>
              </View>
            )}
          </View>
          
          <View className="flex-row items-center mt-1">
            <Feather name="map-pin" size={12} color={theme.subText} />
            <Text className="text-[#888888] text-xs ml-1">
              {location || 'Location not set'}
            </Text>
          </View>
          
          <View className="self-start bg-[#23c55e]/15 px-2 py-1 rounded my-2">
            <Text className="text-[#23c55e] text-[11px] font-bold">{role}</Text>
          </View>
          
          <View className="flex-row items-center">
            <MaterialCommunityIcons name="cricket" size={14} color={theme.subText} />
            <Text className="text-[#888888] text-[11px] ml-1">{batting} Batter</Text>
            {bowling && bowling !== 'None' && bowling !== 'none' ? (
              <>
                <View className="w-[1px] h-3 bg-[#222222] mx-2" />
                <MaterialCommunityIcons name="cricket" size={14} color={theme.subText} />
                <Text className="text-[#888888] text-[11px] ml-1">{bowling}</Text>
              </>
            ) : null}
          </View>
        </View>
      </View>

      {/* Action Buttons */}
      <View className="flex-row gap-3 mb-5">
        {isOwnProfile ? (
          <TouchableOpacity 
            onPress={handleOpenEditModal}
            className="flex-1 flex-row bg-[#23c55e] py-2.5 rounded-lg items-center justify-center"
          >
            <Feather name="edit-3" size={16} color="#000" style={{ marginRight: 6 }} />
            <Text className="text-black text-[13px] font-bold">Edit Profile</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            disabled
            accessibilityState={{ disabled: true }}
            className="flex-1 flex-row bg-[#1a1a1a] border border-[#2a2a2a] py-2.5 rounded-lg items-center justify-center opacity-50"
          >
            <MaterialCommunityIcons name="chat-outline" size={18} color="#888888" style={{ marginRight: 6 }} />
            <Text className="text-[#888888] text-[13px] font-bold">Message</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity className="flex-1 flex-row border border-[#222222] py-2.5 rounded-lg items-center justify-center">
          <Feather name="share-2" size={16} color={theme.text} style={{ marginRight: 6 }} />
          <Text className="text-white text-[13px] font-bold">Share Profile</Text>
        </TouchableOpacity>
      </View>

      {/* Stats Row - Real Counts (Per Section 14) */}
      <View className="flex-row justify-evenly bg-[#1a1a1a] rounded-xl py-4 mb-6 border border-[#222222]">
        <View className="items-center">
          <View className="flex-row items-center mb-1">
            <Feather name="users" size={14} color={theme.subText} />
            <Text className="text-white text-base font-bold ml-1.5">{followers}</Text>
          </View>
          <Text className="text-[#888888] text-[11px]">Followers</Text>
        </View>
        <View className="w-[1px] bg-[#222222]" />
        <View className="items-center">
          <View className="flex-row items-center mb-1">
            <Feather name="user-check" size={14} color={theme.subText} />
            <Text className="text-white text-base font-bold ml-1.5">{following}</Text>
          </View>
          <Text className="text-[#888888] text-[11px]">Following</Text>
        </View>
        <View className="w-[1px] bg-[#222222]" />
        <View className="items-center">
          <View className="flex-row items-center mb-1">
            <Feather name="file-text" size={14} color={theme.subText} />
            <Text className="text-white text-base font-bold ml-1.5">{posts}</Text>
          </View>
          <Text className="text-[#888888] text-[11px]">Posts</Text>
        </View>
      </View>

      {/* Tabs */}
      <View className="flex-row border-b border-[#222222]">
        {TABS.map(tab => (
          <TouchableOpacity 
            key={tab} 
            className={`flex-1 py-3 items-center ${activeTab === tab ? 'border-b-2 border-[#23c55e]' : ''}`} 
            onPress={() => setActiveTab(tab)}
          >
            <Text className={`text-[13px] font-semibold ${activeTab === tab ? 'text-white' : 'text-[#888888]'}`}>{tab}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );

  // ==========================================
  // TAB 1: OVERVIEW
  // ==========================================
  const renderOverview = () => {
    const teamInitials = primaryTeam ? primaryTeam.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase() : 'TM';
    const primaryTeamLogo = `https://ui-avatars.com/api/?name=${encodeURIComponent(teamInitials)}&background=1e3a29&color=fff`;

    return (
      <View className="pt-4">
        
        {/* Cricket Identity Card */}
        <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mx-4 mb-4">
          <Text className="text-[#888888] text-[10px] font-bold tracking-widest uppercase mb-3">CRICKET IDENTITY</Text>
          <View className="flex-row flex-wrap mb-3">
            <View className="w-1/2 mb-3">
              <Text className="text-[#888888] text-[11px] mb-1">Role</Text>
              <Text className="text-white text-[13px] font-semibold">{role}</Text>
            </View>
            <View className="w-1/2 mb-3">
              <Text className="text-[#888888] text-[11px] mb-1">Batting</Text>
              <Text className="text-white text-[13px] font-semibold">{batting}</Text>
            </View>
            <View className="w-1/2 mb-3">
              <Text className="text-[#888888] text-[11px] mb-1">Bowling</Text>
              <Text className="text-white text-[13px] font-semibold">{bowling || 'None'}</Text>
            </View>
            <View className="w-1/2 mb-3">
              <Text className="text-[#888888] text-[11px] mb-1">Experience</Text>
              <Text className="text-white text-[13px] font-semibold">{experience}</Text>
            </View>
          </View>
          
          {/* Primary Team Row */}
          <View className="flex-row items-center border-t border-[#222222] pt-3">
            {primaryTeam ? (
              <>
                <Image source={{ uri: primaryTeamLogo }} className="w-9 h-9 rounded-full bg-[#1a1a1a] mr-3" />
                <View>
                  <Text className="text-[#888888] text-[11px] mb-1">Primary Team</Text>
                  <Text className="text-white text-[13px] font-semibold">{primaryTeam}</Text>
                </View>
              </>
            ) : (
              <View className="flex-row items-center">
                <View className="w-9 h-9 rounded-full bg-[#1a1a1a] border border-[#222222] justify-center items-center mr-3">
                  <Feather name="shield" size={16} color={theme.subText} />
                </View>
                <View>
                  <Text className="text-[#888888] text-[11px] mb-1">Primary Team</Text>
                  <Text className="text-[#666666] text-[13px] italic">No primary team</Text>
                </View>
              </View>
            )}
          </View>
        </View>

        {/* Recent Performance */}
        <View className="flex-row justify-between items-center px-4 mb-3 mt-2">
          <Text className="text-white text-base font-bold">Recent Performance</Text>
          <TouchableOpacity onPress={() => setActiveTab('Matches')}><Text className="text-[#23c55e] text-xs font-bold">See All</Text></TouchableOpacity>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, marginBottom: 16 }}>
          {recentPerformance && recentPerformance.length > 0 ? (
            recentPerformance.map(perf => (
              <View key={perf.id} className="w-[150px] bg-[#1a1a1a] rounded-xl border border-[#222222] p-3 mr-3">
                <View className="flex-row justify-between items-start mb-2">
                  <View className="flex-row items-baseline">
                    <Text className="text-[#23c55e] text-xl font-bold">{perf.score}</Text>
                    {perf.balls ? <Text className="text-[#888888] text-[11px]"> ({perf.balls})</Text> : null}
                  </View>
                  <View className="w-6 h-6 rounded-full bg-[#121212] items-center justify-center"><MaterialCommunityIcons name={perf.icon || 'cricket'} size={16} color={theme.subText} /></View>
                </View>
                <Text className="text-[#888888] text-[11px] mb-0.5">{perf.overs ? perf.overs : `${perf.fours || 0} Fours • ${perf.sixes || 0} Sixes`}</Text>
                <Text className="text-white text-[11px] mb-2" numberOfLines={1}>vs {perf.vs}</Text>
                {perf.potm && <View className="bg-[#23c55e]/15 px-1.5 py-0.5 rounded self-start mb-2"><Text className="text-[#23c55e] text-[9px] font-bold">Player of the Match</Text></View>}
                <View className="flex-row justify-between items-center border-t border-[#222222] pt-2 mt-auto">
                  <Text className="text-[#888888] text-[10px]">{perf.time}</Text>
                  <Feather name="chevron-right" size={16} color={theme.subText} />
                </View>
              </View>
            ))
          ) : (
            <View className="w-[280px] bg-[#1a1a1a] rounded-xl border border-[#222222] p-4 items-center justify-center py-6">
              <MaterialCommunityIcons name="cricket" size={24} color={theme.subText} style={{ marginBottom: 6 }} />
              <Text className="text-white text-xs font-semibold">No matches played yet</Text>
              <Text className="text-[#888888] text-[10px] mt-1 text-center">Complete a match to see your recent performances here</Text>
            </View>
          )}
        </ScrollView>

        {/* Form & Teams Grid */}
        <View className="flex-row px-4">
          {/* FORM */}
          <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 flex-1 mr-2 mb-4">
            <Text className="text-white text-[13px] font-bold mb-3">Form <Text style={{fontWeight:'normal', color:theme.subText}}>(Last 5 Matches)</Text></Text>
            {formData && formData.length > 0 ? (
              <View className="flex-1 flex-row justify-between items-end pt-4">
                {formData.map((data) => {
                  const isWin = data.result === 'W';
                  const barHeight = Math.max((data.score / 100) * 80, 10);
                  return (
                    <View key={data.id} className="items-center">
                      <Text className="text-white text-[9px] mb-1">{data.score}</Text>
                      <View 
                        className={`w-3.5 rounded-t-[2px] mb-1 ${isWin ? 'bg-[#23c55e]' : 'bg-[#e74c3c]'}`} 
                        style={{ height: barHeight }} 
                      />
                      <View className={`border px-1 py-0.5 rounded ${isWin ? 'bg-[#23c55e]/15 border-[#23c55e]' : 'bg-[#e74c3c]/15 border-[#e74c3c]'}`}>
                        <Text className={`text-[8px] font-bold ${isWin ? 'text-[#23c55e]' : 'text-[#e74c3c]'}`}>{data.result}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : (
              <View className="flex-1 justify-center items-center py-6">
                <Text className="text-[#888888] text-xs text-center">No match data available</Text>
              </View>
            )}
          </View>

          {/* TEAMS - Real User Teams */}
          <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 flex-1 ml-2 mb-4">
            <View className="flex-row justify-between items-center mb-3">
              <Text className="text-white text-[13px] font-bold">Teams</Text>
              <TouchableOpacity
                onPress={() => navigation.navigate('MyTeams', { returnDestination: 'Profile' })}
              >
                <Text className="text-[#23c55e] text-xs font-bold">See All</Text>
              </TouchableOpacity>
            </View>

            {teams && teams.length > 0 ? (
              teams.map((team, idx) => {
                const tName = typeof team === 'string' ? team : team.name;
                const tId = typeof team === 'string' ? null : team.id;
                const tLogo = typeof team === 'string' ? null : team.logo;
                const isTeamCap =
                  typeof team !== 'string' &&
                  (team.ownerId === profileOwnerId || team.captainId === profileOwnerId);
                const tInitials = tName ? tName.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase() : 'TM';
                return (
                  <TouchableOpacity
                    key={tId || idx}
                    activeOpacity={tId ? 0.75 : 1}
                    disabled={!tId}
                    onPress={() => {
                      if (!tId) return;
                      navigation.navigate('TeamDetail', {
                        teamId: tId,
                        initialTeam: team,
                        returnDestination: 'Profile',
                      });
                    }}
                    className="flex-row items-center mb-3"
                  >
                    <Image 
                      source={{ uri: tLogo || `https://ui-avatars.com/api/?name=${encodeURIComponent(tInitials)}&background=1e3a29&color=fff` }} 
                      className="w-7 h-7 rounded-full bg-[#1a1a1a] mr-2.5" 
                    />
                    <View className="flex-1">
                      <Text className="text-white text-xs font-semibold" numberOfLines={1}>{tName}</Text>
                      <Text className="text-[#888888] text-[10px] mt-0.5">{isTeamCap ? 'Captain' : role}</Text>
                    </View>
                    <Feather name="chevron-right" size={14} color="#666666" />
                  </TouchableOpacity>
                );
              })
            ) : primaryTeam ? (
              <View className="flex-row items-center mb-3">
                <Image 
                  source={{ uri: primaryTeamLogo }} 
                  className="w-7 h-7 rounded-full bg-[#1a1a1a] mr-2.5" 
                />
                <View className="flex-1">
                  <Text className="text-white text-xs font-semibold" numberOfLines={1}>{primaryTeam}</Text>
                  <Text className="text-[#888888] text-[10px] mt-0.5">{role}</Text>
                </View>
                <Text className="text-[#888888] text-[10px]">Active</Text>
              </View>
            ) : (
              <View className="py-4 items-center">
                <Text className="text-[#888888] text-xs">No teams joined yet</Text>
              </View>
            )}
          </View>
        </View>

        {/* Tournaments & Achievements Grid */}
        <View className="flex-row px-4">
          {/* TOURNAMENTS */}
          <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 flex-1 mr-2 mb-4">
            <View className="flex-row justify-between items-center mb-3">
              <Text className="text-white text-[13px] font-bold">Tournaments</Text>
              <TouchableOpacity><Text className="text-[#23c55e] text-xs font-bold">See All</Text></TouchableOpacity>
            </View>
            {tournaments && tournaments.length > 0 ? (
              tournaments.map((t) => (
                <View key={t.id} className="flex-row items-center mb-3">
                  <View className="w-7 h-7 rounded-full bg-[#f1c40f]/10 items-center justify-center mr-2.5">
                    <Ionicons name="trophy" size={16} color="#f1c40f" />
                  </View>
                  <View className="flex-1">
                    <Text className="text-white text-xs font-semibold" numberOfLines={1}>{t.name}</Text>
                    <Text className="text-[#888888] text-[10px] mt-0.5">{t.status} • {t.year}</Text>
                  </View>
                </View>
              ))
            ) : (
              <View className="py-4 items-center">
                <Text className="text-[#888888] text-xs">No tournaments joined yet</Text>
              </View>
            )}
          </View>

          {/* ACHIEVEMENTS */}
          <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 flex-1 ml-2 mb-4">
            <View className="flex-row justify-between items-center mb-3">
              <Text className="text-white text-[13px] font-bold">Achievements</Text>
              <TouchableOpacity><Text className="text-[#23c55e] text-xs font-bold">See All</Text></TouchableOpacity>
            </View>
            {achievements && achievements.length > 0 ? (
              achievements.map((ach) => (
                <View key={ach.id} className="flex-row items-center mb-3">
                  {ach.iconSet === 'Ionicons' ? (
                    <Ionicons name={ach.icon} size={16} color={ach.color} style={{ marginRight: 8 }} />
                  ) : (
                    <MaterialCommunityIcons name={ach.icon} size={16} color={ach.color} style={{ marginRight: 8 }} />
                  )}
                  <Text className="text-white text-xs font-semibold flex-1" numberOfLines={1}>{ach.title}</Text>
                  <Text className="text-[#888888] text-[10px]">{ach.value}</Text>
                </View>
              ))
            ) : (
              <View className="py-4 items-center">
                <Text className="text-[#888888] text-xs">No achievements yet</Text>
              </View>
            )}
          </View>
        </View>

      </View>
    );
  };

  // ==========================================
  // TAB 2: STATS
  // ==========================================
  const renderStats = () => (
    <View className="pt-4">
      {/* Batting Stats */}
      <View className="flex-row justify-between items-center px-4 mb-3 mt-2">
        <View className="flex-row items-center">
          <MaterialCommunityIcons name="cricket" size={18} color={theme.subText} style={{ marginRight: 8 }} />
          <Text className="text-white text-base font-bold">Batting</Text>
        </View>
        <TouchableOpacity 
          onPress={() => {
            const nextIdx = (MATCH_FILTERS.indexOf(activeMatchFilter) + 1) % MATCH_FILTERS.length;
            setActiveMatchFilter(MATCH_FILTERS[nextIdx]);
          }}
          className="flex-row items-center bg-[#121212] border border-[#222222] px-2.5 py-1 rounded-md"
        >
          <Text className="text-white text-[11px] mr-1.5">{activeMatchFilter === 'All' ? 'All Formats' : activeMatchFilter}</Text>
          <Feather name="chevron-down" size={14} color={theme.subText} />
        </TouchableOpacity>
      </View>
      <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mx-4 mb-4">
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Matches</Text><Text className="text-white text-base font-bold">{battingStats.matches}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Runs</Text><Text className="text-white text-base font-bold">{battingStats.runs.toLocaleString()}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Average</Text><Text className="text-[#23c55e] text-base font-bold">{battingStats.average}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Strike Rate</Text><Text className="text-[#23c55e] text-base font-bold">{battingStats.strikeRate}</Text></View>
        </View>
        <View className="h-[1px] bg-[#222222] my-3" />
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Highest Score</Text><Text className="text-white text-base font-bold">{battingStats.highestScore}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">50s</Text><Text className="text-white text-base font-bold">{battingStats.fifties}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">100s</Text><Text className="text-white text-base font-bold">{battingStats.hundreds}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">4s</Text><Text className="text-white text-base font-bold">{battingStats.fours}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">6s</Text><Text className="text-white text-base font-bold">{battingStats.sixes}</Text></View>
        </View>
      </View>

      {/* Bowling Stats */}
      <View className="flex-row justify-between items-center px-4 mb-3 mt-2">
        <View className="flex-row items-center">
          <MaterialCommunityIcons name="cricket" size={18} color={theme.subText} style={{ marginRight: 8 }} />
          <Text className="text-white text-base font-bold">Bowling</Text>
        </View>
        <TouchableOpacity 
          onPress={() => {
            const nextIdx = (MATCH_FILTERS.indexOf(activeMatchFilter) + 1) % MATCH_FILTERS.length;
            setActiveMatchFilter(MATCH_FILTERS[nextIdx]);
          }}
          className="flex-row items-center bg-[#121212] border border-[#222222] px-2.5 py-1 rounded-md"
        >
          <Text className="text-white text-[11px] mr-1.5">{activeMatchFilter === 'All' ? 'All Formats' : activeMatchFilter}</Text>
          <Feather name="chevron-down" size={14} color={theme.subText} />
        </TouchableOpacity>
      </View>
      <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mx-4 mb-4">
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Matches</Text><Text className="text-white text-base font-bold">{bowlingStats.matches}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Overs</Text><Text className="text-white text-base font-bold">{bowlingStats.oversDisplay}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Wickets</Text><Text className="text-[#23c55e] text-base font-bold">{bowlingStats.wickets}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Economy</Text><Text className="text-[#23c55e] text-base font-bold">{bowlingStats.economy}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Average</Text><Text className="text-white text-base font-bold">{bowlingStats.average}</Text></View>
        </View>
        <View className="h-[1px] bg-[#222222] my-3" />
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Best Bowling</Text><Text className="text-white text-base font-bold">{bowlingStats.bestBowling}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">5 Wickets</Text><Text className="text-white text-base font-bold">{bowlingStats.fiveWickets}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Maiden Overs</Text><Text className="text-white text-base font-bold">{bowlingStats.maidens}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Dot Balls</Text><Text className="text-white text-base font-bold">{bowlingStats.dots}</Text></View>
        </View>
      </View>

      {/* Fielding Stats */}
      <View className="flex-row justify-between items-center px-4 mb-3 mt-2">
        <View className="flex-row items-center">
          <MaterialCommunityIcons name="hand-back-right" size={18} color={theme.subText} style={{ marginRight: 8 }} />
          <Text className="text-white text-base font-bold">Fielding</Text>
        </View>
      </View>
      <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mx-4 mb-4">
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Catches</Text><Text className="text-[#23c55e] text-base font-bold">{fieldingStats.catches}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Run Outs</Text><Text className="text-white text-base font-bold">{fieldingStats.runOuts}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Stumpings</Text><Text className="text-white text-base font-bold">{fieldingStats.stumpings}</Text></View>
          <View className="items-center w-[22%] mb-3"><Text className="text-[#888888] text-[10px] mb-1">Direct Hits</Text><Text className="text-white text-base font-bold">{fieldingStats.directHits}</Text></View>
        </View>
      </View>
    </View>
  );

  // ==========================================
  // TAB 3: MATCHES
  // ==========================================
  const renderMatches = () => (
    <View className="pt-4">
      {/* Match Summary */}
      <View className="flex-row justify-between items-center px-4 mb-3 mt-2">
        <Text className="text-white text-base font-bold">Match Summary</Text>
        <TouchableOpacity 
          onPress={() => {
            const nextIdx = (MATCH_FILTERS.indexOf(activeMatchFilter) + 1) % MATCH_FILTERS.length;
            setActiveMatchFilter(MATCH_FILTERS[nextIdx]);
          }}
          className="flex-row items-center bg-[#121212] border border-[#222222] px-2.5 py-1 rounded-md"
        >
          <Text className="text-white text-[11px] mr-1.5">{activeMatchFilter === 'All' ? 'All Formats' : activeMatchFilter}</Text>
          <Feather name="chevron-down" size={14} color={theme.subText} />
        </TouchableOpacity>
      </View>
      <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mx-4 mb-4">
        <View className="flex-row flex-wrap justify-between">
          <View className="items-center w-[22%] mb-3"><Ionicons name="trophy-outline" size={18} color={theme.subText} style={{marginBottom:4}}/><Text className="text-[#888888] text-[10px] mb-1">Matches</Text><Text className="text-white text-base font-bold">{matchSummary.matches}</Text></View>
          <View className="items-center w-[22%] mb-3"><Ionicons name="medal-outline" size={18} color={theme.subText} style={{marginBottom:4}}/><Text className="text-[#888888] text-[10px] mb-1">Won</Text><Text className="text-white text-base font-bold">{matchSummary.won}</Text></View>
          <View className="items-center w-[22%] mb-3"><Feather name="bar-chart-2" size={18} color={theme.subText} style={{marginBottom:4}}/><Text className="text-[#888888] text-[10px] mb-1">Win %</Text><Text className="text-white text-base font-bold">{matchSummary.winPercentage}</Text></View>
          <View className="items-center w-[22%] mb-3"><Feather name="star" size={18} color={theme.subText} style={{marginBottom:4}}/><Text className="text-[#888888] text-[10px] mb-1">POTM</Text><Text className="text-white text-base font-bold">{matchSummary.potmCount}</Text></View>
        </View>
      </View>

      {/* Match History Header & Filters */}
      <View className="flex-row justify-between items-center px-4 mb-3 mt-4">
        <View className="flex-row items-center">
          <Feather name="calendar" size={18} color={theme.text} style={{ marginRight: 8 }} />
          <Text className="text-white text-base font-bold">Match History</Text>
        </View>
        <Feather name="chevron-right" size={18} color={theme.subText} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, marginBottom: 16 }}>
        {MATCH_FILTERS.map(filter => (
          <TouchableOpacity 
            key={filter} 
            className={`border px-4 py-1.5 rounded-2xl mr-2 ${activeMatchFilter === filter ? 'bg-[#23c55e]/15 border-[#23c55e]' : 'bg-[#121212] border-[#222222]'}`} 
            onPress={() => setActiveMatchFilter(filter)}
          >
            <Text className={`text-xs font-semibold ${activeMatchFilter === filter ? 'text-[#23c55e]' : 'text-[#888888]'}`}>{filter}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Match List */}
      <View className="px-4 pb-6">
        {matchHistory && matchHistory.length > 0 ? (
          matchHistory.map(match => (
            <View key={match.id} className="bg-[#121212] rounded-xl border border-[#222222] mb-4 overflow-hidden">
              <View className="flex-row items-center p-3 border-b border-[#222222]">
                <View className="bg-[#1a1a1a] border border-[#222222] px-1.5 py-0.5 rounded mr-2"><Text className="text-[#23c55e] text-[9px] font-bold">{match.format}</Text></View>
                <Text className="text-[#888888] text-[11px] flex-1" numberOfLines={1}>{match.league}</Text>
                <Text className="text-[#888888] text-[10px]">{match.time}</Text>
              </View>
              
              <View className="flex-row p-3">
                <View className="flex-1 pr-3 justify-center">
                  <View className="flex-row items-center mb-2">
                    <Image source={{uri: match.logoA}} className="w-6 h-6 rounded-full bg-[#1a1a1a] mr-2" />
                    <Text className="text-white text-[13px] font-semibold" numberOfLines={1}>{match.teamA}</Text>
                  </View>
                  <Text className="text-[#888888] text-[10px] font-bold my-1 pl-2">VS</Text>
                  <View className="flex-row items-center mb-2">
                    <Image source={{uri: match.logoB}} className="w-6 h-6 rounded-full bg-[#1a1a1a] mr-2" />
                    <Text className="text-white text-[13px] font-semibold" numberOfLines={1}>{match.teamB}</Text>
                  </View>
                  <Text className={`text-[11px] font-bold mt-2 ${match.result.includes('Won') ? 'text-[#23c55e]' : (match.result.includes('Tied') ? 'text-[#eab308]' : 'text-[#e74c3c]')}`}>{match.result}</Text>
                </View>

                <View className="w-[140px] bg-[#1a1a1a] rounded-lg border border-[#222222] p-2.5 relative">
                  <View className="flex-row justify-between items-center mb-2">
                    <Text className="text-[#888888] text-[9px] uppercase tracking-wider">Your Performance</Text>
                    {match.potm && <View className="flex-row items-center bg-[#f1c40f]/15 px-1 py-0.5 rounded"><Ionicons name="star" size={10} color="#f1c40f"/><Text className="text-[#f1c40f] text-[8px] font-bold ml-0.5">POTM</Text></View>}
                  </View>
                  <View className="flex-row items-baseline">
                    <Text className="text-white text-lg font-bold">{match.myScore}</Text>
                    {match.myBalls && match.myBalls !== '0' ? <Text className="text-[#888888] text-[11px]"> ({match.myBalls})</Text> : null}
                  </View>
                  <Text className="text-[#888888] text-[10px] mt-1">{match.extraInfo ? match.extraInfo : `${match.myFours || 0} Fours • ${match.mySixes || 0} Sixes`}</Text>
                  <Feather name="chevron-right" size={16} color={theme.subText} style={{ position: 'absolute', right: 12, top: '50%' }} />
                </View>
              </View>
            </View>
          ))
        ) : (
          <View className="bg-[#121212] rounded-xl border border-[#222222] p-6 items-center justify-center my-2">
            <MaterialCommunityIcons name="cricket" size={28} color={theme.subText} style={{ marginBottom: 8 }} />
            <Text className="text-white text-sm font-bold">No Completed Matches</Text>
            <Text className="text-[#888888] text-xs text-center mt-1">
              {activeMatchFilter !== 'All' ? `No ${activeMatchFilter} matches found.` : 'Play and complete matches to see your match history here.'}
            </Text>
          </View>
        )}

        {matchHistory && matchHistory.length > 0 && (
          <TouchableOpacity className="bg-[#121212] border border-[#222222] rounded-lg py-3 flex-row justify-center items-center">
            <Text className="text-white text-xs font-bold mr-1">View All Matches</Text>
            <Feather name="chevron-right" size={16} color={theme.subText} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  // ==========================================
  // TAB 4: POSTS - Real Author Identity
  // ==========================================
  const renderPosts = () => (
    <View className="pt-4">
      {/* Post Filters */}
      <View className="flex-row justify-between px-4 mb-4">
        <TouchableOpacity className="flex-1 flex-row items-center justify-center py-2 border-b-2 border-[#23c55e]">
          <Feather name="list" size={14} color={theme.primary} style={{ marginRight: 6 }} />
          <Text className="text-xs font-semibold text-white">All Posts</Text>
        </TouchableOpacity>
        <TouchableOpacity className="flex-1 flex-row items-center justify-center py-2 border-b-2 border-transparent">
          <Feather name="image" size={14} color={theme.subText} style={{ marginRight: 6 }} />
          <Text className="text-[#888888] text-xs font-semibold">Photos</Text>
        </TouchableOpacity>
        <TouchableOpacity className="flex-1 flex-row items-center justify-center py-2 border-b-2 border-transparent">
          <Feather name="play-circle" size={14} color={theme.subText} style={{ marginRight: 6 }} />
          <Text className="text-[#888888] text-xs font-semibold">Videos</Text>
        </TouchableOpacity>
        <TouchableOpacity className="flex-1 flex-row items-center justify-center py-2 border-b-2 border-transparent">
          <Feather name="bar-chart-2" size={14} color={theme.subText} style={{ marginRight: 6 }} />
          <Text className="text-[#888888] text-xs font-semibold">Performances</Text>
        </TouchableOpacity>
      </View>

      {/* Feed - Displaying real user as post author */}
      {POSTS_FEED.map((post) => (
        <View key={post.id} className="bg-[#0a0a0a] border-b border-[#222222] py-4 px-4">
          <View className="flex-row items-center mb-3">
            <Image source={{ uri: avatar }} className="w-9 h-9 rounded-full mr-2.5 bg-[#121212]" />
            <View className="flex-1">
              <View className="flex-row items-center">
                <Text className="text-white text-sm font-bold">{name}</Text>
                <MaterialCommunityIcons name="check-decagram" size={14} color={theme.primary} style={{ marginLeft: 4 }} />
              </View>
              <Text className="text-[#888888] text-[11px] mt-0.5">{username} • {post.time}</Text>
            </View>
            <TouchableOpacity><Feather name="more-horizontal" size={20} color={theme.subText} /></TouchableOpacity>
          </View>

          <Text className="text-white text-[13px] leading-5 mb-3">{post.text}</Text>

          {/* Single Image */}
          {Boolean(post.image) && <Image source={{ uri: post.image }} className="w-full h-[200px] rounded-xl bg-[#1a1a1a] mb-3" />}

          {/* Performance Embed */}
          {post.isPerformance && recentPerformance.length > 0 && (
            <View className="bg-[#121212] rounded-xl border border-[#222222] p-4 mb-3">
              {recentPerformance[0].potm && (
                <View className="flex-row items-center mb-3">
                  <Ionicons name="trophy" size={14} color="#f1c40f" style={{ marginRight: 6 }}/>
                  <Text className="text-[#23c55e] text-xs font-bold">Player of the Match</Text>
                </View>
              )}
              <View className="flex-row justify-between items-center">
                <View>
                  <View className="flex-row items-baseline">
                    <Text className="text-white text-lg font-bold">{recentPerformance[0].score}</Text>
                    {recentPerformance[0].balls && recentPerformance[0].balls !== '0' ? (
                      <Text className="text-[#888888] text-[11px]"> ({recentPerformance[0].balls})</Text>
                    ) : null}
                  </View>
                  <Text className="text-[#888888] text-[10px] mt-1">
                    {recentPerformance[0].overs ? recentPerformance[0].overs : `${recentPerformance[0].fours || 0} Fours • ${recentPerformance[0].sixes || 0} Sixes`}
                  </Text>
                </View>
                <View className="items-center">
                  <View className="flex-row items-center mb-1">
                    <Image source={{uri: `https://ui-avatars.com/api/?name=${encodeURIComponent(recentPerformance[0].vs || 'OP')}&background=b9770e&color=fff`}} className="w-5 h-5 rounded-full mr-1.5" />
                    <Text className="text-white text-xs font-bold">vs {recentPerformance[0].vs}</Text>
                  </View>
                  <Text className="text-[#23c55e] text-[11px] font-bold">Match Performance</Text>
                </View>
                <View className="items-center">
                  <View className="flex-row items-center mb-1">
                    <Feather name="calendar" size={12} color={theme.subText} style={{ marginRight: 4 }} />
                    <Text className="text-[#888888] text-[11px]">{recentPerformance[0].time}</Text>
                  </View>
                  <Text className="text-[#888888] text-[11px]">Match Record</Text>
                </View>
              </View>
            </View>
          )}

          {/* Multiple Images Grid */}
          {Boolean(post.images?.length) && (
            <View className="flex-row h-[200px] mb-3">
              <Image source={{ uri: post.images[0] }} className="w-full h-full rounded-lg bg-[#1a1a1a]" style={{ flex: 2, marginRight: 4 }} />
              <View className="flex-1">
                <Image source={{ uri: post.images[1] }} className="w-full h-full rounded-lg bg-[#1a1a1a]" style={{ marginBottom: 4 }} />
                <Image source={{ uri: post.images[2] }} className="w-full h-full rounded-lg bg-[#1a1a1a]" />
              </View>
            </View>
          )}

          <View className="flex-row items-center">
            <TouchableOpacity className="flex-row items-center mr-6"><Feather name="heart" size={18} color={theme.subText} /><Text className="text-[#888888] text-xs ml-1.5">{post.likes}</Text></TouchableOpacity>
            <TouchableOpacity className="flex-row items-center mr-6"><Feather name="message-circle" size={18} color={theme.subText} /><Text className="text-[#888888] text-xs ml-1.5">{post.comments}</Text></TouchableOpacity>
            <TouchableOpacity className="flex-row items-center mr-6"><Feather name="corner-up-right" size={18} color={theme.subText} /><Text className="text-[#888888] text-xs ml-1.5">{post.shares}</Text></TouchableOpacity>
            <View className="flex-1 items-end">
              <TouchableOpacity><Feather name="bookmark" size={18} color={theme.subText} /></TouchableOpacity>
            </View>
          </View>
        </View>
      ))}

      {/* End of posts indicator */}
      <View className="items-center justify-center py-10">
        <View className="w-10 h-10 rounded-lg bg-[#1a1a1a] border border-[#222222] items-center justify-center mb-3"><Feather name="edit" size={20} color={theme.primary} /></View>
        <Text className="text-white text-sm font-bold mb-1">No more posts yet</Text>
        <Text className="text-[#888888] text-xs">New posts will appear here.</Text>
      </View>
    </View>
  );

  // ==========================================
  // 3-DOT OPTIONS MENU MODAL
  // ==========================================
  const renderMenuModal = () => (
    <Modal
      visible={showMenuModal}
      transparent
      animationType="slide"
      onRequestClose={() => setShowMenuModal(false)}
    >
      <TouchableOpacity
        activeOpacity={1}
        onPress={() => setShowMenuModal(false)}
        className="flex-1 bg-black/70 justify-end"
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={(e) => e.stopPropagation()}
          className="bg-[#121212] border-t border-[#222222] rounded-t-3xl p-5"
        >
          {/* Header */}
          <View className="flex-row justify-between items-center pb-3 border-b border-[#222222] mb-3">
            <Text className="text-white text-base font-bold">Profile Options</Text>
            <TouchableOpacity onPress={() => setShowMenuModal(false)} className="p-1">
              <Feather name="x" size={20} color="#888888" />
            </TouchableOpacity>
          </View>

          {/* Edit Profile Option (Own profile only) */}
          {isOwnProfile && (
            <TouchableOpacity
              onPress={handleOpenEditModal}
              className="p-3.5 bg-[#181818] rounded-xl mb-2.5 flex-row items-center active:bg-[#202020]"
            >
              <View className="w-8 h-8 rounded-lg bg-[#222222] items-center justify-center mr-3">
                <Feather name="edit-3" size={16} color="#ffffff" />
              </View>
              <Text className="text-white text-sm font-semibold flex-1">Edit Profile</Text>
              <Feather name="chevron-right" size={16} color="#666666" />
            </TouchableOpacity>
          )}

          {/* My Tournaments Option */}
          <TouchableOpacity
            onPress={() => {
              setShowMenuModal(false);
              navigation.navigate('MyTournaments', { returnDestination: 'Profile' });
            }}
            className="p-3.5 bg-[#181818] rounded-xl mb-2.5 flex-row items-center active:bg-[#202020]"
          >
            <View className="w-8 h-8 rounded-lg bg-[#222222] items-center justify-center mr-3">
              <Ionicons name="trophy-outline" size={16} color="#23c55e" />
            </View>
            <Text className="text-white text-sm font-semibold flex-1">My Tournaments</Text>
            <Feather name="chevron-right" size={16} color="#666666" />
          </TouchableOpacity>

          {/* Share Profile */}
          <TouchableOpacity
            onPress={() => setShowMenuModal(false)}
            className="p-3.5 bg-[#181818] rounded-xl mb-2.5 flex-row items-center active:bg-[#202020]"
          >
            <View className="w-8 h-8 rounded-lg bg-[#222222] items-center justify-center mr-3">
              <Feather name="share-2" size={16} color="#ffffff" />
            </View>
            <Text className="text-white text-sm font-semibold flex-1">Share Profile</Text>
            <Feather name="chevron-right" size={16} color="#666666" />
          </TouchableOpacity>

          {/* Logout Item (Own profile only) */}
          {isOwnProfile && (
            <TouchableOpacity
              onPress={() => {
                setShowMenuModal(false);
                setShowLogoutConfirmModal(true);
              }}
              className="p-3.5 bg-[#2a1315] border border-[#ef4444]/30 rounded-xl mt-1 flex-row items-center active:bg-[#38181c]"
            >
              <View className="w-8 h-8 rounded-lg bg-[#3f1618] items-center justify-center mr-3">
                <Feather name="log-out" size={16} color="#ef4444" />
              </View>
              <Text className="text-[#ef4444] text-sm font-bold flex-1">Logout</Text>
              <Feather name="chevron-right" size={16} color="#ef4444" />
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );

  // ==========================================
  // EDIT PROFILE MODAL (Per Section 16 & 6)
  // ==========================================
  const renderEditProfileModal = () => (
    <Modal
      visible={showEditModal}
      transparent
      animationType="slide"
      onRequestClose={() => setShowEditModal(false)}
    >
      <KeyboardAvoidingView 
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 bg-black/80 justify-end"
      >
        <View className="bg-[#121212] border-t border-[#222222] rounded-t-3xl p-5 max-h-[88%]">
          {/* Header */}
          <View className="flex-row justify-between items-center pb-3 border-b border-[#222222] mb-4">
            <Text className="text-white text-base font-bold">Edit Profile</Text>
            <TouchableOpacity onPress={() => setShowEditModal(false)} className="p-1">
              <Feather name="x" size={20} color="#888888" />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} className="mb-4">
            {/* Full Name */}
            <Text className="text-xs font-semibold mb-1 text-[#888888]">Full Name</Text>
            <TextInput
              value={editName}
              onChangeText={setEditName}
              className="bg-[#1a1a1a] border border-[#222222] text-white rounded-xl px-4 py-2.5 mb-3 text-sm"
              placeholder="e.g. Arjun Reddy"
              placeholderTextColor="#666666"
            />

            {/* Username */}
            <Text className="text-xs font-semibold mb-1 text-[#888888]">Username</Text>
            <TextInput
              value={editUsername}
              onChangeText={setEditUsername}
              className="bg-[#1a1a1a] border border-[#222222] text-white rounded-xl px-4 py-2.5 mb-3 text-sm"
              placeholder="e.g. arjunreddy"
              placeholderTextColor="#666666"
              autoCapitalize="none"
            />

            {/* Location */}
            <Text className="text-xs font-semibold mb-1 text-[#888888]">Location</Text>
            <TextInput
              value={editLocation}
              onChangeText={setEditLocation}
              className="bg-[#1a1a1a] border border-[#222222] text-white rounded-xl px-4 py-2.5 mb-3 text-sm"
              placeholder="e.g. Hyderabad, India"
              placeholderTextColor="#666666"
            />

            {/* Playing Role */}
            <Text className="text-xs font-semibold mb-1.5 text-[#888888]">Role</Text>
            <View className="flex-row flex-wrap gap-2 mb-3">
              {['Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper'].map((r) => (
                <TouchableOpacity
                  key={r}
                  onPress={() => setEditRole(r)}
                  className={`px-3 py-1.5 rounded-lg border ${editRole === r ? 'bg-[#23c55e]/20 border-[#23c55e]' : 'bg-[#1a1a1a] border-[#222222]'}`}
                >
                  <Text className={`text-xs ${editRole === r ? 'text-[#23c55e] font-bold' : 'text-[#888888]'}`}>{r}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Batting Style */}
            <Text className="text-xs font-semibold mb-1.5 text-[#888888]">Batting Style</Text>
            <View className="flex-row flex-wrap gap-2 mb-3">
              {['Right-Handed', 'Left-Handed', 'Switch Hitter'].map((b) => (
                <TouchableOpacity
                  key={b}
                  onPress={() => setEditBatting(b)}
                  className={`px-3 py-1.5 rounded-lg border ${editBatting === b ? 'bg-[#23c55e]/20 border-[#23c55e]' : 'bg-[#1a1a1a] border-[#222222]'}`}
                >
                  <Text className={`text-xs ${editBatting === b ? 'text-[#23c55e] font-bold' : 'text-[#888888]'}`}>{b}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Bowling Style */}
            <Text className="text-xs font-semibold mb-1.5 text-[#888888]">Bowling Style</Text>
            <View className="flex-row flex-wrap gap-2 mb-3">
              {['None', 'Right-Arm Medium', 'Right-Arm Fast', 'Left-Arm Fast', 'Right-Arm Spin', 'Left-Arm Spin'].map((bw) => (
                <TouchableOpacity
                  key={bw}
                  onPress={() => setEditBowling(bw)}
                  className={`px-3 py-1.5 rounded-lg border ${editBowling === bw ? 'bg-[#23c55e]/20 border-[#23c55e]' : 'bg-[#1a1a1a] border-[#222222]'}`}
                >
                  <Text className={`text-xs ${editBowling === bw ? 'text-[#23c55e] font-bold' : 'text-[#888888]'}`}>{bw}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Experience */}
            <Text className="text-xs font-semibold mb-1.5 text-[#888888]">Experience</Text>
            <View className="flex-row flex-wrap gap-2 mb-3">
              {['College', 'Club', 'Turf', 'College • Club • Turf', 'Beginner', 'Advanced'].map((e) => (
                <TouchableOpacity
                  key={e}
                  onPress={() => setEditExperience(e)}
                  className={`px-3 py-1.5 rounded-lg border ${editExperience === e ? 'bg-[#23c55e]/20 border-[#23c55e]' : 'bg-[#1a1a1a] border-[#222222]'}`}
                >
                  <Text className={`text-xs ${editExperience === e ? 'text-[#23c55e] font-bold' : 'text-[#888888]'}`}>{e}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Primary Team */}
            <Text className="text-xs font-semibold mb-1 text-[#888888]">Primary Team</Text>
            <TextInput
              value={editTeam}
              onChangeText={setEditTeam}
              className="bg-[#1a1a1a] border border-[#222222] text-white rounded-xl px-4 py-2.5 mb-4 text-sm"
              placeholder="e.g. Warriors XI or Falcons CC"
              placeholderTextColor="#666666"
            />
          </ScrollView>

          {/* Action Buttons */}
          <View className="flex-row gap-3">
            <TouchableOpacity
              onPress={() => setShowEditModal(false)}
              className="flex-1 py-3 rounded-xl bg-[#1a1a1a] border border-[#333333] items-center justify-center"
            >
              <Text className="text-[#888888] text-sm font-bold">Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              disabled={isSaving}
              onPress={handleSaveProfile}
              className="flex-1 py-3 rounded-xl bg-[#23c55e] items-center justify-center"
            >
              {isSaving ? (
                <ActivityIndicator size="small" color="#000000" />
              ) : (
                <Text className="text-black text-sm font-bold">Save Changes</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );

  // ==========================================
  // LOGOUT CONFIRMATION DIALOG MODAL
  // ==========================================
  const renderLogoutConfirmModal = () => (
    <Modal
      visible={showLogoutConfirmModal}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!isLoggingOut) setShowLogoutConfirmModal(false);
      }}
    >
      <View className="flex-1 bg-black/75 justify-center items-center px-5">
        <View className="bg-[#121212] border border-[#222222] rounded-2xl p-5 w-full max-w-sm">
          {/* Destructive Icon Badge */}
          <View className="w-12 h-12 rounded-full bg-[#2a1315] border border-[#ef4444]/40 items-center justify-center mb-4 self-center">
            <Feather name="log-out" size={22} color="#ef4444" />
          </View>

          {/* Title and Confirmation Prompt */}
          <Text className="text-white text-lg font-bold text-center mb-1.5">Logout?</Text>
          <Text className="text-[#888888] text-sm text-center mb-6">
            Are you sure you want to logout?
          </Text>

          {/* Action Buttons */}
          <View className="flex-row">
            <TouchableOpacity
              disabled={isLoggingOut}
              onPress={() => setShowLogoutConfirmModal(false)}
              className="flex-1 py-3 rounded-xl bg-[#1a1a1a] border border-[#333333] items-center justify-center mr-2 active:bg-[#252525]"
            >
              <Text className="text-[#888888] text-sm font-bold">Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              disabled={isLoggingOut}
              onPress={handleLogout}
              className="flex-1 py-3 rounded-xl bg-[#ef4444] items-center justify-center ml-2 active:bg-[#dc2626]"
            >
              {isLoggingOut ? (
                <View className="flex-row items-center justify-center">
                  <ActivityIndicator size="small" color="#ffffff" />
                  <Text className="text-white text-sm font-bold ml-2">Logging out...</Text>
                </View>
              ) : (
                <Text className="text-white text-sm font-bold">Logout</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );

  // ==========================================
  // MAIN RENDER
  // ==========================================
  return (
    <SafeAreaView className="flex-1 bg-[#0a0a0a]">
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 80 }}>
        {renderProfileHeader()}
        {activeTab === 'Overview' && renderOverview()}
        {activeTab === 'Stats' && renderStats()}
        {activeTab === 'Matches' && renderMatches()}
        {activeTab === 'Posts' && renderPosts()}
      </ScrollView>
      {renderMenuModal()}
      {renderEditProfileModal()}
      {renderLogoutConfirmModal()}
    </SafeAreaView>
  );
}