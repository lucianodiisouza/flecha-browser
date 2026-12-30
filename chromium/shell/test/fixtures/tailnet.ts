/**
 * A made-up network as `tailscale status --json` tells of it: the shape is that of
 * ipnstate.Status (tailscale/tailscale), every name and address in it is invented.
 */
export const statusJson = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({
    Version: '1.90.0-t0000000-g0000000',
    TUN: true,
    BackendState: 'Running',
    HaveNodeKey: true,
    AuthURL: '',
    TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'],
    Self: { ID: 'n1', HostName: 'Desk', DNSName: 'desk.made-up.ts.net.', OS: 'macOS', TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'], AllowedIPs: ['100.64.0.1/32', 'fd7a:115c:a1e0::1/128'], Online: true },
    Health: [],
    MagicDNSSuffix: 'made-up.ts.net',
    CurrentTailnet: { Name: 'someone@example.com', MagicDNSSuffix: 'made-up.ts.net', MagicDNSEnabled: true },
    ExtraRecords: [{ Name: 'wiki.example.internal', Type: 'A', Value: '100.64.0.9' }],
    Peer: {
      'nodekey:01': { ID: 'n2', HostName: 'NAS', DNSName: 'nas.made-up.ts.net.', OS: 'linux', TailscaleIPs: ['100.64.0.2', 'fd7a:115c:a1e0::2'], AllowedIPs: ['100.64.0.2/32', 'fd7a:115c:a1e0::2/128'], Online: true },
      // A router: the network behind it, and all of the internet as an exit node.
      'nodekey:02': {
        ID: 'n3', HostName: 'router', DNSName: 'router.made-up.ts.net.', OS: 'linux', TailscaleIPs: ['100.64.0.3'],
        AllowedIPs: ['100.64.0.3/32', '10.20.0.0/16', '0.0.0.0/0', '::/0'], PrimaryRoutes: ['10.20.0.0/16', 'fd00:1:2::/64'], Online: false, ExitNodeOption: true,
      },
      // Shared by someone else: it keeps the name it has in its own network.
      'nodekey:03': { ID: 'n4', HostName: 'photos', DNSName: 'photos.someone-else.ts.net.', TailscaleIPs: ['100.64.0.4'], AllowedIPs: ['100.64.0.4/32'], Online: true },
      // Someone this network shares a device with: not one to open.
      'nodekey:04': { ID: 'n5', HostName: 'theirs', DNSName: 'theirs.third.ts.net.', TailscaleIPs: ['100.64.0.5'], ShareeNode: true, Online: true },
      'nodekey:05': { ID: 'n6', HostName: '<img src=x>', DNSName: '<img src=x>.made-up.ts.net.', TailscaleIPs: ['100.64.0.6'], Online: true },
    },
    User: {},
    ...patch,
  });
