// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-

const Lang = imports.lang;
const Cinnamon = imports.gi.Cinnamon;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Signals = imports.signals;
const Meta = imports.gi.Meta;

const Util = imports.misc.util;

const INDICATOR_SERVICE = 'indicator-application-service';
const INDICATOR_BUS_NAME = 'com.canonical.indicator.application';
const XAPP_SN_WATCHER_BUS_NAME = 'org.x.StatusNotifierWatcher';

// Lets an xapp-sn-watcher that lost out to the indicator service finish exiting,
// otherwise the request to start it could be answered by the outgoing process.
const SN_WATCHER_START_DELAY = 500;

// xapp-status launches xapp-sn-watcher too, a couple of seconds into startup. If
// that one takes over just as the service goes away, applications may be halfway
// through switching to a legacy tray icon and end up with two. Wait until it has
// given up, so that we decide when xapp-sn-watcher comes back.
const INDICATOR_SERVICE_KILL_DELAY = 5000;

const STANDARD_TRAY_ICON_IMPLEMENTATIONS = {
    'bluetooth-applet': 'bluetooth',
    'gnome-volume-control-applet': 'volume', // renamed to gnome-sound-applet
                                             // when moved to control center                                                
    'gnome-sound-applet': 'volume',
    'nm-applet': 'network',
    'gnome-power-manager': 'battery',
    'keyboard': 'keyboard',
    'a11y-keyboard': 'a11y',
    'kbd-scrolllock': 'keyboard',
    'kbd-numlock': 'keyboard',
    'kbd-capslock': 'keyboard',
    'ibus-ui-gtk': 'input-method'
};

function StatusIconDispatcher() {
    this._init();
}

StatusIconDispatcher.prototype = {
    _init: function() {
        if (Meta.is_wayland_compositor()) {
            return;
        }

        this._traymanager = new Cinnamon.TrayManager();
        this._traymanager.connect('tray-icon-added', Lang.bind(this, this._onTrayIconAdded));
        this._traymanager.connect('tray-icon-removed', Lang.bind(this, this._onTrayIconRemoved));

        this._indicatorServiceSeen = false;
        this._blockIndicatorService();
    },
    
    // Yet-another-Ubuntu-workaround - their app-indicator service claims
    // org.kde.StatusNotifierWatcher, which makes xapp-sn-watcher exit and leaves
    // applications registering their icons with something we never display.
    // http://bugzilla.gnome.org/show_bug.cgi=id=621382
    //
    // Killing it now is enough when Cinnamon restarts, but at login the session
    // manager only launches it after we've started, so watch for it as well.
    _blockIndicatorService: function() {
        Util.killall(INDICATOR_SERVICE);

        Gio.bus_watch_name(Gio.BusType.SESSION, INDICATOR_BUS_NAME,
                           Gio.BusNameWatcherFlags.NONE,
                           this._onIndicatorServiceAppeared.bind(this),
                           this._onIndicatorServiceVanished.bind(this));
    },

    _onIndicatorServiceAppeared: function() {
        global.log(`Stopping ${INDICATOR_SERVICE}, it prevents status icons from being shown`);
        this._indicatorServiceSeen = true;

        GLib.timeout_add(GLib.PRIORITY_DEFAULT, INDICATOR_SERVICE_KILL_DELAY, () => {
            Util.killall(INDICATOR_SERVICE);
            return GLib.SOURCE_REMOVE;
        });
    },

    _onIndicatorServiceVanished: function() {
        // Also called when the watch is set up and the service isn't running.
        if (!this._indicatorServiceSeen)
            return;

        this._indicatorServiceSeen = false;

        // This does nothing if xapp-sn-watcher is still running.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, SN_WATCHER_START_DELAY, () => {
            Gio.DBus.session.call(
                'org.freedesktop.DBus',
                '/org/freedesktop/DBus',
                'org.freedesktop.DBus',
                'StartServiceByName',
                new GLib.Variant('(su)', [XAPP_SN_WATCHER_BUS_NAME, 0]),
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                (connection, result) => {
                    try {
                        connection.call_finish(result);
                    } catch (e) {
                        global.logWarning(`Could not start xapp-sn-watcher: ${e.message}`);
                    }
                });
            return GLib.SOURCE_REMOVE;
        });
    },

    redisplay: function() {
        this.emit('before-redisplay');
        this._traymanager.redisplay();
        this.emit('after-redisplay');
    },

    start: function(themeWidget) {
        this._traymanager.manage_screen(themeWidget);
    },

    set_tray_orientation: function(orientation) {
        this._traymanager.set_orientation(orientation);
    },

    _onTrayIconAdded: function(o, icon) {
        let wmClass = (icon.wm_class || 'unknown').toLowerCase();
        let role = STANDARD_TRAY_ICON_IMPLEMENTATIONS[wmClass];
        if (!role) role = wmClass;        
        this.emit('status-icon-added', icon, role);
    },

    _onTrayIconRemoved: function(o, icon) {
        this.emit('status-icon-removed', icon);
    }
};
Signals.addSignalMethods(StatusIconDispatcher.prototype);
