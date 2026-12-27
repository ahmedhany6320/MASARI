/**
 * App entry — expo-router's own entry, with a safety net around it.
 *
 * In a release build, anything that throws while the app starts or renders
 * leaves an empty dark window and no clue what failed. That is exactly what
 * 1.1.0 did on the owner's phone, and there is no debugger attached to it.
 *
 * So this mirrors `expo-router/entry-classic` line for line, and adds:
 *  - a try around loading the router, for errors thrown while modules load;
 *  - an error boundary around the whole app, for errors thrown while rendering;
 *  - a global handler, for fatal errors thrown anywhere else.
 * Each one ends on the same screen: the error, printed, with screenshots
 * allowed so it can be sent.
 */
// `@expo/metro-runtime` MUST be the first import (as in expo-router's entry).
import '@expo/metro-runtime';

import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { renderRootComponent } from 'expo-router/build/renderRootComponent';

function hideSplash() {
  try {
    require('expo-router/build/utils/splash').hideAsync();
  } catch {}
}

// The router hides the splash only once the first screen is ready. If the
// app is stuck before that, the splash would cover the screen forever and
// whatever went wrong would stay invisible behind it.
setTimeout(hideSplash, 8000);

function allowScreenshots() {
  try {
    require('expo-screen-capture').allowScreenCaptureAsync();
  } catch {}
}

function describe(error) {
  if (!error) return 'unknown error';
  return String(error.stack || error.message || error);
}

function ErrorScreen({ error }) {
  React.useEffect(() => {
    hideSplash();
    allowScreenshots();
  }, []);
  return (
    <View style={{ flex: 1, backgroundColor: '#1b1514', paddingTop: 60, paddingHorizontal: 20 }}>
      <Text style={{ color: '#ff8a75', fontSize: 20, fontWeight: '700', marginBottom: 12 }}>
        مصاري مقدرش يفتح — صوّر الشاشة دي وابعتها
      </Text>
      <ScrollView>
        <Text selectable style={{ color: '#f2eae7', fontSize: 12, fontFamily: 'monospace' }}>
          {describe(error)}
        </Text>
      </ScrollView>
    </View>
  );
}

// Fatal errors outside rendering are routed to whoever is listening.
let fatal = null;
const listeners = new Set();
try {
  const previous = global.ErrorUtils && global.ErrorUtils.getGlobalHandler();
  if (global.ErrorUtils) {
    global.ErrorUtils.setGlobalHandler((error, isFatal) => {
      if (isFatal) {
        fatal = error;
        listeners.forEach((l) => l(error));
        // Swallowed on purpose: the default handler would kill the app before
        // anyone could read what went wrong.
        return;
      }
      if (previous) previous(error, isFatal);
    });
  }
} catch {}

class Guard extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: fatal };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidMount() {
    this.listen = (error) => this.setState({ error });
    listeners.add(this.listen);
  }
  componentWillUnmount() {
    listeners.delete(this.listen);
  }
  render() {
    if (this.state.error) return <ErrorScreen error={this.state.error} />;
    return this.props.children;
  }
}

let App = null;
let loadError = null;
try {
  App = require('expo-router/build/qualified-entry').App;
} catch (e) {
  loadError = e;
}

function Root() {
  if (loadError || !App) return <ErrorScreen error={loadError} />;
  return (
    <Guard>
      <App />
    </Guard>
  );
}

renderRootComponent(Root);
