import 'react-native-gesture-handler';
import React, { useState, useEffect, useCallback } from 'react';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import { PaperProvider, MD3LightTheme, MD3DarkTheme, adaptNavigationTheme } from 'react-native-paper';
import { AudioProvider } from './src/context/AudioContext';
import LibraryScreen from './src/screens/LibraryScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import { DownloadStatusBanner } from './src/components/DownloadStatusBanner';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { keepAliveService } from './src/services/KeepAliveService';
import { adService } from './src/services/AdService';

const Stack = createStackNavigator();

// Aesthetic "Sakura Minimalist" Light Theme
const customLightTheme = {
  ...MD3LightTheme,
  colors: {
    ...MD3LightTheme.colors,
    primary: '#D81B60',
    primaryContainer: '#FCE4EC',
    secondary: '#00ACC1',
    secondaryContainer: '#E0F7FA',
    surface: '#FFFFFF',
    background: '#FFF8FA', // Softest Pink Tint
    outline: '#E1E1E1',
    onSurface: '#2D2D2D',
  },
};

// Aesthetic "Synthwave Night" Dark Theme
const customDarkTheme = {
  ...MD3DarkTheme,
  colors: {
    ...MD3DarkTheme.colors,
    primary: '#FF2E63', // Neon Pink
    primaryContainer: '#252A34',
    secondary: '#08D9D6', // Neon Cyan
    secondaryContainer: '#1A1A2E',
    surface: '#16213E', // Deep Navy Surface
    background: '#1A1A2E', // Deep Space Blue Background
    outline: '#393E46',
    onSurface: '#EAEAEA',
  },
};

const { LightTheme: navLightTheme, DarkTheme: navDarkTheme } = adaptNavigationTheme({
  reactNavigationLight: DefaultTheme,
  reactNavigationDark: DarkTheme,
  materialLight: customLightTheme,
  materialDark: customDarkTheme,
});

export default function App() {
  const systemColorScheme = useColorScheme();
  const [isDarkMode, setIsDarkMode] = useState(systemColorScheme === 'dark');
  const isDarkModeRef = React.useRef(isDarkMode);
  isDarkModeRef.current = isDarkMode;

  useEffect(() => {
    loadTheme();
    keepAliveService.init();
    // Pre-fetch universal Wheel Ad config from server immediately at app boot
    adService.getAdConfig(true).catch(() => {});
  }, []);

  const loadTheme = async () => {
    try {
      const savedTheme = await AsyncStorage.getItem('theme');
      if (savedTheme === 'dark' || savedTheme === 'light') {
        const nextDark = savedTheme === 'dark';
        isDarkModeRef.current = nextDark;
        setIsDarkMode(nextDark);
      }
    } catch (_) {}
  };

  const toggleTheme = useCallback(() => {
    const newMode = !isDarkModeRef.current;
    isDarkModeRef.current = newMode;
    setIsDarkMode(newMode);
    AsyncStorage.setItem('theme', newMode ? 'dark' : 'light').catch(() => {});
  }, []);

  const theme = isDarkMode ? customDarkTheme : customLightTheme;
  const navigationTheme = isDarkMode ? navDarkTheme : navLightTheme;

  return (
    <GestureHandlerRootView style={{ flex: 1, height: '100%' }}>
      <AudioProvider>
        <PaperProvider theme={theme}>
          <NavigationContainer theme={navigationTheme}>
            <Stack.Navigator
              initialRouteName="Library"
              screenOptions={{
                cardStyle: { flex: 1, height: '100%' },
              }}
            >
              <Stack.Screen
                name="Library"
                component={LibraryScreen}
              />
              <Stack.Screen
                name="Player"
                component={PlayerScreen}
                options={{
                  title: 'Now Playing',
                  headerStyle: { backgroundColor: theme.colors.surface, elevation: 0, shadowOpacity: 0 },
                  headerTintColor: theme.colors.onSurface,
                  headerTitleStyle: { fontWeight: '900', letterSpacing: 1 },
                }}
              />
              <Stack.Screen
                name="Settings"
                component={SettingsScreen}
                initialParams={{ toggleTheme }}
                options={{
                  title: 'Settings',
                  headerStyle: { backgroundColor: theme.colors.surface, elevation: 0, shadowOpacity: 0 },
                  headerTintColor: theme.colors.onSurface,
                  headerTitleStyle: { fontWeight: '900', letterSpacing: 1 },
                }}
              />
            </Stack.Navigator>
          </NavigationContainer>
          <DownloadStatusBanner />
        </PaperProvider>
      </AudioProvider>
    </GestureHandlerRootView>
  );
}
