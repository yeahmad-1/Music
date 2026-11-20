import React, { useState, useEffect } from 'react';
import { View, StyleSheet, ScrollView, Alert, Image, TouchableOpacity, Linking, Platform, ActivityIndicator } from 'react-native';
import { Text, Switch, Divider, useTheme, Button, TextInput, Dialog, Portal, IconButton, Card } from 'react-native-paper';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { adService, WheelAdConfig, defaultAdConfig, normalizeImageUrl, normalizeTargetUrl } from '../services/AdService';
import { keepAliveService, KeepAliveConfig } from '../services/KeepAliveService';

const SettingsScreen = ({ route }: any) => {
  const theme = useTheme();
  const { toggleTheme } = route.params;
  const isDarkMode = theme.dark;

  // Owner Admin States
  const [isOwnerUnlocked, setIsOwnerUnlocked] = useState(false);
  const [pinDialogVisible, setPinDialogVisible] = useState(false);
  const [changePinDialogVisible, setChangePinDialogVisible] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  // Ad Configuration States
  const [adConfig, setAdConfig] = useState<WheelAdConfig>(defaultAdConfig);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [isPickingImage, setIsPickingImage] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isSyncingRemote, setIsSyncingRemote] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [suggestedJsonUrl, setSuggestedJsonUrl] = useState<string | null>(null);

  // Server Keep-Alive States
  const [keepAliveConfig, setKeepAliveConfig] = useState<KeepAliveConfig>(keepAliveService.getConfig());
  const [isPingingNow, setIsPingingNow] = useState(false);
  const [pingFeedback, setPingFeedback] = useState<string | null>(null);

  useEffect(() => {
    loadAdSettings();
    keepAliveService.init().then(cfg => {
      setKeepAliveConfig({ ...cfg });
    });
    const unsubscribeKeepAlive = keepAliveService.subscribe((cfg) => {
      setKeepAliveConfig({ ...cfg });
    });
    const unsubscribeAds = adService.subscribe((cfg) => {
      setAdConfig(cfg);
    });
    return () => {
      unsubscribeKeepAlive();
      unsubscribeAds();
    };
  }, []);

  const loadAdSettings = async () => {
    const config = await adService.getAdConfig();
    setAdConfig(config);
  };

  const handleVerifyPin = async () => {
    const isValid = await adService.verifyPin(pinInput);
    if (isValid) {
      setIsOwnerUnlocked(true);
      setPinDialogVisible(false);
      setPinInput('');
      setPinError(null);
    } else {
      setPinError('Incorrect Owner PIN. Default PIN is 1994.');
    }
  };

  const handleChangePin = async () => {
    if (newPinInput.trim().length >= 4) {
      await adService.setCustomPin(newPinInput.trim());
      setChangePinDialogVisible(false);
      setNewPinInput('');
      Alert.alert('Success', 'Owner PIN updated successfully.');
    } else {
      Alert.alert('Error', 'PIN must be at least 4 characters.');
    }
  };

  const handlePickAdImage = async () => {
    try {
      setIsPickingImage(true);
      setPreviewError(null);
      const result = await DocumentPicker.getDocumentAsync({
        type: ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        setIsPickingImage(false);
        return;
      }

      const asset = result.assets[0];

      if (Platform.OS === 'web') {
        if ((asset as any).file) {
          const file = (asset as any).file as File;
          const reader = new FileReader();
          reader.onload = () => {
            const base64Uri = reader.result as string;
            setAdConfig(prev => ({ ...prev, imageUrl: base64Uri }));
            setPreviewError(null);
            setIsPickingImage(false);
          };
          reader.onerror = () => {
            Alert.alert('Error', 'Failed to read image file');
            setIsPickingImage(false);
          };
          reader.readAsDataURL(file);
        } else if (asset.uri) {
          const resp = await fetch(asset.uri);
          const blob = await resp.blob();
          const reader = new FileReader();
          reader.onloadend = () => {
            const base64Uri = reader.result as string;
            setAdConfig(prev => ({ ...prev, imageUrl: base64Uri }));
            setPreviewError(null);
            setIsPickingImage(false);
          };
          reader.readAsDataURL(blob);
        }
      } else {
        try {
          const base64 = await FileSystem.readAsStringAsync(asset.uri, {
            encoding: 'base64',
          });
          const mime = asset.mimeType || 'image/png';
          const dataUri = `data:${mime};base64,${base64}`;
          setAdConfig(prev => ({ ...prev, imageUrl: dataUri }));
          setPreviewError(null);
        } catch {
          setAdConfig(prev => ({ ...prev, imageUrl: asset.uri }));
        }
        setIsPickingImage(false);
      }
    } catch (err: any) {
      console.error('Error picking ad image:', err);
      Alert.alert('Upload Error', err?.message || 'Could not pick image file.');
      setIsPickingImage(false);
    }
  };

  const handleImageUrlChange = (text: string) => {
    setPreviewError(null);
    const trimmed = text.trim();

    if (trimmed.endsWith('.json') || trimmed.includes('/ads.json') || trimmed.includes('gist.github')) {
      setSuggestedJsonUrl(trimmed);
    } else {
      setSuggestedJsonUrl(null);
    }

    const normalized = normalizeImageUrl(text);
    setAdConfig(prev => ({ ...prev, imageUrl: normalized }));
  };

  const handleSyncRemoteNow = async () => {
    if (!adConfig.remoteConfigUrl?.trim()) {
      setSyncFeedback('Error: Please enter a Remote Sync Config URL first.');
      return;
    }
    setIsSyncingRemote(true);
    setSyncFeedback(null);
    try {
      const result = await adService.syncRemoteConfig(adConfig.remoteConfigUrl.trim());
      if (result.success && result.config) {
        setAdConfig(result.config);
        setPreviewError(null);
        setSyncFeedback('✓ Successfully synced ad config from remote URL!');
        setTimeout(() => setSyncFeedback(null), 4000);
      } else {
        setSyncFeedback(`✗ Sync failed: ${result.error || 'Unknown error'}`);
      }
    } catch (e: any) {
      setSyncFeedback(`✗ Sync error: ${e?.message || 'Failed'}`);
    } finally {
      setIsSyncingRemote(false);
    }
  };

  const handleTestDestinationLink = () => {
    if (!adConfig.targetUrl?.trim()) {
      Alert.alert('No Link', 'Please enter a Sponsor Destination URL first.');
      return;
    }
    const target = normalizeTargetUrl(adConfig.targetUrl);
    Linking.openURL(target).catch(err => {
      Alert.alert('Link Error', `Could not open URL: ${err?.message || target}`);
    });
  };

  const handleSaveAdConfig = async () => {
    const saved = await adService.saveAdConfig(adConfig);
    setAdConfig(saved);
    setSaveSuccessMsg('✓ Ad settings saved and active on Player Screen!');
    setTimeout(() => setSaveSuccessMsg(null), 3500);
  };

  const handleManualPing = async () => {
    if (!keepAliveConfig.serverUrl.trim()) return;
    setIsPingingNow(true);
    setPingFeedback(null);
    try {
      const result = await keepAliveService.sendPing();
      setPingFeedback(result.message);
    } catch (e: any) {
      setPingFeedback(`Error: ${e?.message || 'Failed'}`);
    } finally {
      setIsPingingNow(false);
    }
  };

  const handleSaveKeepAlive = async () => {
    const updated = await keepAliveService.updateConfig({
      serverUrl: keepAliveConfig.serverUrl.trim(),
      enabled: keepAliveConfig.enabled,
    });
    setKeepAliveConfig(updated);
    setPingFeedback('Keep-Alive configuration saved! Server will be pinged every 4 minutes.');
    setTimeout(() => setPingFeedback(null), 4000);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView style={{ flex: 1 }}>
        {/* Appearance Section */}
        <View style={styles.section}>
          <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14 }]}>
            Appearance
          </Text>
          <View style={styles.row}>
            <Text style={{ color: theme.colors.onSurface, fontSize: 16 }}>Dark Mode</Text>
            <Switch value={isDarkMode} onValueChange={toggleTheme} color={theme.colors.primary} />
          </View>
        </View>

        <Divider />

        {/* Server Keep-Alive Section */}
        <View style={styles.section}>
          <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14 }]}>
            Server Keep-Alive Heartbeat
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 12 }}>
            Automatically sends a lightweight request to your backend every 4 minutes to prevent free-tier cloud servers (Render, Heroku, Railway, etc.) from sleeping.
          </Text>

          <View style={[styles.row, { paddingVertical: 4 }]}>
            <Text style={{ color: theme.colors.onSurface, fontSize: 15, fontWeight: 'bold' }}>4-Minute Heartbeat Ping</Text>
            <Switch
              value={keepAliveConfig.enabled}
              onValueChange={async (val) => {
                const updated = await keepAliveService.updateConfig({ enabled: val });
                setKeepAliveConfig(updated);
              }}
              color={theme.colors.primary}
            />
          </View>

          <TextInput
            label="Server URL to Ping"
            placeholder="https://my-backend.onrender.com/health"
            value={keepAliveConfig.serverUrl}
            onChangeText={(text) => setKeepAliveConfig({ ...keepAliveConfig, serverUrl: text })}
            mode="outlined"
            style={[styles.input, { marginTop: 8 }]}
            autoCapitalize="none"
            autoCorrect={false}
            activeOutlineColor={theme.colors.primary}
          />

          {keepAliveConfig.lastPingTime && (
            <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4, marginBottom: 8 }}>
              Last Ping: {new Date(keepAliveConfig.lastPingTime).toLocaleTimeString()} ({keepAliveConfig.lastPingStatus || 'Pending'})
            </Text>
          )}

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
            <Button
              mode="outlined"
              icon="radio-tower"
              onPress={handleManualPing}
              loading={isPingingNow}
              disabled={isPingingNow || !keepAliveConfig.serverUrl.trim()}
              textColor={theme.colors.primary}
              style={{ flex: 1 }}
            >
              Ping Now
            </Button>
            <Button
              mode="contained"
              icon="content-save"
              onPress={handleSaveKeepAlive}
              buttonColor={theme.colors.primary}
              style={{ flex: 1 }}
            >
              Save URL
            </Button>
          </View>

          {pingFeedback && (
            <Text variant="bodySmall" style={{ color: pingFeedback.startsWith('Failed') ? '#D32F2F' : '#4CAF50', marginTop: 8, fontWeight: 'bold' }}>
              {pingFeedback}
            </Text>
          )}
        </View>

        <Divider />

        {/* Owner & Ad Management Section */}
        <View style={styles.section}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.primary, letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 14, marginBottom: 0 }]}>
              App Owner & Ads Management
            </Text>
            {isOwnerUnlocked && (
              <IconButton
                icon="lock"
                size={20}
                iconColor={theme.colors.primary}
                onPress={() => setIsOwnerUnlocked(false)}
              />
            )}
          </View>

          {!isOwnerUnlocked ? (
            <Card style={{ backgroundColor: theme.colors.surface, elevation: 1, padding: 8 }}>
              <Card.Content>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 14 }}>
                  Only the app owner can configure advertisements, wheel banners, and remote ad sync endpoints.
                </Text>
                <Button
                  mode="contained"
                  icon="shield-key"
                  onPress={() => {
                    setPinError(null);
                    setPinDialogVisible(true);
                  }}
                  buttonColor={theme.colors.primary}
                >
                  Unlock Owner Dashboard
                </Button>
              </Card.Content>
            </Card>
          ) : (
            <Card style={{ backgroundColor: theme.colors.surface, elevation: 2, padding: 6 }}>
              <Card.Content>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}>
                  <IconButton icon="check-decagram" iconColor={theme.colors.secondary} size={24} style={{ margin: 0, marginRight: 8 }} />
                  <Text variant="titleSmall" style={{ color: theme.colors.secondary, fontWeight: 'bold' }}>
                    OWNER MODE ACTIVE
                  </Text>
                </View>

                {/* Ad Toggle */}
                <View style={[styles.row, { paddingVertical: 6 }]}>
                  <Text style={{ color: theme.colors.onSurface, fontWeight: 'bold' }}>Enable Wheel Ads</Text>
                  <Switch
                    value={adConfig.enabled}
                    onValueChange={(val) => setAdConfig({ ...adConfig, enabled: val })}
                    color={theme.colors.secondary}
                  />
                </View>

                {/* Interactive Live Ad Wheel Preview Box */}
                <View style={[styles.previewContainer, {
                  backgroundColor: theme.dark ? '#0D1B2A' : '#F1F5F9',
                  borderColor: theme.dark ? '#1E293B' : '#E2E8F0',
                }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text variant="labelLarge" style={{ color: theme.colors.primary, fontWeight: '900', letterSpacing: 1.5, textTransform: 'uppercase', fontSize: 13 }}>
                      Live Ad Wheel Preview
                    </Text>
                    <View style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: adConfig.enabled ? '#10B98122' : '#EF444422',
                      borderWidth: 1,
                      borderColor: adConfig.enabled ? '#10B981' : '#EF4444',
                    }}>
                      <Text style={{ fontSize: 11, fontWeight: 'bold', color: adConfig.enabled ? '#10B981' : '#EF4444' }}>
                        {adConfig.enabled ? 'ACTIVE ON PLAYER' : 'DISABLED'}
                      </Text>
                    </View>
                  </View>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 14 }}>
                    Real-time preview of the revolving wheel on the Player Screen.
                  </Text>

                  <View style={{ alignItems: 'center', marginVertical: 8 }}>
                    {/* Circular Wheel Preview */}
                    <View style={{
                      width: 170,
                      height: 170,
                      borderRadius: 85,
                      borderWidth: 3,
                      borderColor: adConfig.enabled ? theme.colors.secondary : (theme.dark ? '#334155' : '#CBD5E1'),
                      backgroundColor: theme.dark ? '#0F3460' : '#FFF0F3',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      shadowColor: adConfig.enabled ? theme.colors.secondary : '#000',
                      shadowOffset: { width: 0, height: 0 },
                      shadowOpacity: adConfig.enabled ? (theme.dark ? 0.8 : 0.4) : 0.1,
                      shadowRadius: 14,
                      elevation: 4,
                    }}>
                      {adConfig.imageUrl && !previewError ? (
                        <Image
                          source={{ uri: adConfig.imageUrl }}
                          style={{ width: 140, height: 140, borderRadius: 70 }}
                          resizeMode="cover"
                          onLoadStart={() => setPreviewLoading(true)}
                          onLoad={() => {
                            setPreviewLoading(false);
                            setPreviewError(null);
                          }}
                          onError={() => {
                            setPreviewLoading(false);
                            setPreviewError('Failed to display image. Ensure direct PNG/JPG link or use Upload from Device.');
                          }}
                        />
                      ) : (
                        <Image
                          source={require("../../assets/icon.png")}
                          style={{ width: 140, height: 140, borderRadius: 70, opacity: previewError ? 0.35 : 0.85 }}
                          resizeMode="cover"
                        />
                      )}

                      {previewLoading && (
                        <View style={{ position: 'absolute', backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 20, padding: 8 }}>
                          <ActivityIndicator size="small" color="#FFF" />
                        </View>
                      )}
                    </View>

                    {/* Status Message */}
                    {previewError ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10, paddingHorizontal: 8 }}>
                        <IconButton icon="alert-circle" iconColor="#EF4444" size={18} style={{ margin: 0 }} />
                        <Text variant="bodySmall" style={{ color: '#EF4444', fontWeight: 'bold', marginLeft: 4, flex: 1, textAlign: 'center' }}>
                          {previewError}
                        </Text>
                      </View>
                    ) : adConfig.imageUrl ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}>
                        <IconButton icon="check-circle" iconColor="#10B981" size={18} style={{ margin: 0 }} />
                        <Text variant="bodySmall" style={{ color: '#10B981', fontWeight: 'bold', marginLeft: 4 }}>
                          Image Loaded Successfully
                        </Text>
                      </View>
                    ) : (
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8, fontStyle: 'italic' }}>
                        No custom ad image set (Default App Icon shown)
                      </Text>
                    )}

                    {/* Sponsor Badge Preview */}
                    <View style={{
                      marginTop: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 3,
                      borderRadius: 12,
                      backgroundColor: theme.colors.secondaryContainer,
                      borderWidth: 1,
                      borderColor: theme.colors.secondary,
                      opacity: adConfig.enabled ? 1 : 0.5,
                    }}>
                      <Text variant="labelSmall" style={{ color: theme.colors.secondary, fontWeight: 'bold', letterSpacing: 1 }}>
                        {adConfig.sponsorName ? `SPONSORED • ${adConfig.sponsorName.toUpperCase()}` : 'SPONSORED'}
                      </Text>
                    </View>

                    {/* Destination Link Test */}
                    {adConfig.targetUrl ? (
                      <TouchableOpacity
                        onPress={handleTestDestinationLink}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          marginTop: 10,
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 8,
                          backgroundColor: theme.dark ? '#1E293B' : '#E2E8F0',
                        }}
                      >
                        <IconButton icon="open-in-new" size={16} iconColor={theme.colors.primary} style={{ margin: 0 }} />
                        <Text variant="labelSmall" style={{ color: theme.colors.primary, fontWeight: 'bold', marginLeft: 2 }}>
                          Test Click Destination Link
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>

                {/* Sponsor Name */}
                <TextInput
                  label="Sponsor Name"
                  placeholder="e.g. My Brand / Partner"
                  value={adConfig.sponsorName}
                  onChangeText={(text) => setAdConfig({ ...adConfig, sponsorName: text })}
                  mode="outlined"
                  style={styles.input}
                  activeOutlineColor={theme.colors.secondary}
                />

                {/* Image Upload + Link Controls */}
                <View style={{ marginBottom: 14 }}>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurface, fontWeight: 'bold', marginBottom: 6 }}>
                    Ad Image (Upload from Device or Paste Link)
                  </Text>
                  
                  <View style={{ flexDirection: 'row', gap: 10, marginBottom: 8 }}>
                    <Button
                      mode="contained"
                      icon="upload"
                      onPress={handlePickAdImage}
                      loading={isPickingImage}
                      disabled={isPickingImage}
                      buttonColor={theme.colors.secondary}
                      textColor="#FFF"
                      style={{ flex: 1 }}
                    >
                      Upload from Device
                    </Button>
                    {adConfig.imageUrl ? (
                      <Button
                        mode="outlined"
                        icon="close"
                        onPress={() => {
                          setAdConfig(prev => ({ ...prev, imageUrl: '' }));
                          setPreviewError(null);
                        }}
                        textColor="#EF4444"
                        style={{ borderColor: '#EF4444' }}
                      >
                        Clear Image
                      </Button>
                    ) : null}
                  </View>

                  <TextInput
                    label="Or Paste Ad Image Direct URL (PNG/JPG/WEBP)"
                    placeholder="https://example.com/banner.png or Google Drive link"
                    value={adConfig.imageUrl.startsWith('data:image/') ? '[Custom Image Uploaded from Device]' : adConfig.imageUrl}
                    onChangeText={handleImageUrlChange}
                    mode="outlined"
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                    activeOutlineColor={theme.colors.secondary}
                    disabled={adConfig.imageUrl.startsWith('data:image/')}
                    right={adConfig.imageUrl ? (
                      <TextInput.Icon
                        icon="close-circle"
                        onPress={() => {
                          setAdConfig(prev => ({ ...prev, imageUrl: '' }));
                          setPreviewError(null);
                        }}
                      />
                    ) : undefined}
                  />
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: -4, marginBottom: 6 }}>
                    Direct image links (PNG/JPG/WEBP) or Google Drive, Dropbox, GitHub, and Imgur links are automatically converted.
                  </Text>

                  {suggestedJsonUrl && (
                    <Card style={{ backgroundColor: theme.colors.primaryContainer, marginTop: 4, marginBottom: 8, padding: 8 }}>
                      <Text variant="bodySmall" style={{ color: theme.colors.primary, fontWeight: 'bold' }}>
                        💡 This link ends in .json! Is this your Remote Ad Manifest?
                      </Text>
                      <Button
                        mode="text"
                        icon="arrow-down"
                        textColor={theme.colors.primary}
                        compact
                        onPress={() => {
                          setAdConfig(prev => ({
                            ...prev,
                            imageUrl: '',
                            remoteConfigUrl: suggestedJsonUrl,
                          }));
                          setSuggestedJsonUrl(null);
                        }}
                      >
                        Set as Remote Sync Config URL
                      </Button>
                    </Card>
                  )}
                </View>

                {/* Sponsor Destination URL */}
                <TextInput
                  label="Sponsor Destination URL (Click Link)"
                  placeholder="https://example.com/promo"
                  value={adConfig.targetUrl}
                  onChangeText={(text) => setAdConfig({ ...adConfig, targetUrl: text })}
                  mode="outlined"
                  style={styles.input}
                  autoCapitalize="none"
                  autoCorrect={false}
                  activeOutlineColor={theme.colors.secondary}
                />

                {/* Remote Sync Config URL */}
                <View style={{ marginTop: 6, marginBottom: 12 }}>
                  <TextInput
                    label="Remote Sync Config URL (Optional)"
                    placeholder="https://raw.githubusercontent.com/.../ads.json"
                    value={adConfig.remoteConfigUrl || ''}
                    onChangeText={(text) => {
                      setSyncFeedback(null);
                      setAdConfig(prev => ({ ...prev, remoteConfigUrl: text }));
                    }}
                    mode="outlined"
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                    activeOutlineColor={theme.colors.secondary}
                  />
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, flex: 1, marginRight: 8 }}>
                      Host a live JSON file to update ads across all user devices anytime.
                    </Text>
                    <Button
                      mode="outlined"
                      icon="cloud-sync"
                      compact
                      onPress={handleSyncRemoteNow}
                      loading={isSyncingRemote}
                      disabled={isSyncingRemote || !adConfig.remoteConfigUrl?.trim()}
                      textColor={theme.colors.secondary}
                      style={{ borderColor: theme.colors.secondary }}
                    >
                      Sync Now
                    </Button>
                  </View>
                  {syncFeedback && (
                    <Text variant="bodySmall" style={{
                      color: syncFeedback.startsWith('✓') ? '#10B981' : '#EF4444',
                      fontWeight: 'bold',
                      marginTop: 6,
                    }}>
                      {syncFeedback}
                    </Text>
                  )}
                </View>

                {saveSuccessMsg && (
                  <Text variant="bodySmall" style={{ color: '#4CAF50', fontWeight: 'bold', marginBottom: 10 }}>
                    {saveSuccessMsg}
                  </Text>
                )}

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
                  <Button
                    mode="outlined"
                    onPress={() => setChangePinDialogVisible(true)}
                    textColor={theme.colors.onSurfaceVariant}
                    style={{ flex: 1, marginRight: 8 }}
                  >
                    Change PIN
                  </Button>
                  <Button
                    mode="contained"
                    icon="content-save"
                    onPress={handleSaveAdConfig}
                    buttonColor={theme.colors.primary}
                    style={{ flex: 1 }}
                  >
                    Save Ads
                  </Button>
                </View>
              </Card.Content>
            </Card>
          )}
        </View>

        <Divider />
      </ScrollView>

      {/* PIN Verification Modal */}
      <Portal>
        <Dialog visible={pinDialogVisible} onDismiss={() => setPinDialogVisible(false)} style={{ backgroundColor: theme.colors.surface }}>
          <Dialog.Title style={{ fontWeight: 'bold' }}>Owner Authentication</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 14 }}>
              Enter your Owner Secret PIN to access ad campaign controls. (Default PIN: 1994)
            </Text>
            <TextInput
              label="Owner PIN"
              value={pinInput}
              onChangeText={(text) => {
                setPinInput(text);
                setPinError(null);
              }}
              secureTextEntry
              keyboardType="numeric"
              mode="outlined"
              activeOutlineColor={theme.colors.primary}
            />
            {pinError && (
              <Text variant="bodySmall" style={{ color: '#D32F2F', marginTop: 8 }}>
                {pinError}
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setPinDialogVisible(false)}>Cancel</Button>
            <Button onPress={handleVerifyPin} textColor={theme.colors.primary}>Unlock</Button>
          </Dialog.Actions>
        </Dialog>

        {/* Change PIN Modal */}
        <Dialog visible={changePinDialogVisible} onDismiss={() => setChangePinDialogVisible(false)} style={{ backgroundColor: theme.colors.surface }}>
          <Dialog.Title style={{ fontWeight: 'bold' }}>Change Owner PIN</Dialog.Title>
          <Dialog.Content>
            <TextInput
              label="New PIN (min 4 digits)"
              value={newPinInput}
              onChangeText={setNewPinInput}
              secureTextEntry
              keyboardType="numeric"
              mode="outlined"
              activeOutlineColor={theme.colors.primary}
            />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setChangePinDialogVisible(false)}>Cancel</Button>
            <Button onPress={handleChangePin} textColor={theme.colors.primary}>Update PIN</Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      <View style={[styles.footer, { borderTopColor: theme.colors.outline }]}>
        <Text style={{ color: theme.colors.onSurfaceVariant, letterSpacing: 2, fontWeight: 'bold', fontSize: 11 }}>
          ALL RIGHTS RESERVED TO SHAHIDr
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  section: {
    padding: 20,
  },
  sectionTitle: {
    marginBottom: 15,
    fontWeight: 'bold',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
  },
  input: {
    marginBottom: 10,
  },
  previewContainer: {
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 20,
    marginTop: 4,
  },
  footer: {
    padding: 20,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  }
});

export default SettingsScreen;
