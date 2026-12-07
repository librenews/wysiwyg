# frozen_string_literal: true

require "test_helper"

class CimdResolverTest < ActiveSupport::TestCase
  teardown do
    Oauth::CimdResolver.test_fetcher = nil
    Oauth::CimdResolver.test_dns_resolver = nil
  end

  test "rejects non-HTTPS, root, query, fragment, userinfo, dot-segment, and literal private URLs" do
    invalid_urls = [
      "http://client.example.test/oauth/client.json",
      "https://client.example.test/",
      "https://client.example.test",
      "https://client.example.test/oauth/client.json?env=prod",
      "https://client.example.test/oauth/client.json#frag",
      "https://user:pass@client.example.test/oauth/client.json",
      "https://client.example.test/oauth/../admin/client.json",
      "https://localhost/oauth/client.json",
      "https://127.0.0.1/oauth/client.json",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/oauth/client.json",
      "https://192.168.1.10/oauth/client.json",
      "https://[::1]/oauth/client.json"
    ]

    invalid_urls.each do |url|
      assert_raises(Oauth::CimdResolver::ResolutionError, "Expected #{url} to be rejected") do
        Oauth::CimdResolver.resolve_application!(url)
      end
    end
  end

  test "blocks DNS rebinding to private, loopback, link-local, CGNAT, and IPv6 ULA ranges" do
    forbidden_ips = [
      "0.0.0.0",
      "127.0.0.1",
      "10.1.2.3",
      "100.64.0.10",
      "169.254.169.254",
      "172.16.5.4",
      "192.168.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1"
    ]

    url = "https://rebind.example.test/oauth/client.json"
    Oauth::CimdResolver.test_fetcher = ->(_u) { flunk "Fetcher must not execute when DNS resolves to private IP" }

    forbidden_ips.each do |ip|
      Oauth::CimdResolver.test_dns_resolver = ->(_host) { [ip] }
      err = assert_raises(Oauth::CimdResolver::ResolutionError, "Expected #{ip} to be blocked") do
        Oauth::CimdResolver.resolve_application!(url)
      end
      assert_match(/forbidden private or local IP/i, err.message)
    end
  end

  test "rejects mismatched client_id, unsafe redirect URIs, confidential auth methods, and oversize bodies" do
    url = "https://client.example.test/oauth/client.json"
    Oauth::CimdResolver.test_dns_resolver = ->(_host) { ["93.184.216.34"] }

    # Mismatched client_id
    Oauth::CimdResolver.test_fetcher = ->(_u) {
      JSON.generate(
        client_id: "https://other.example.test/oauth/client.json",
        client_name: "Spoof",
        redirect_uris: ["http://127.0.0.1:8888/callback"]
      )
    }
    assert_raises(Oauth::CimdResolver::ResolutionError) { Oauth::CimdResolver.resolve_application!(url) }

    # Unsafe javascript: redirect_uri
    Oauth::CimdResolver.test_fetcher = ->(_u) {
      JSON.generate(
        client_id: url,
        client_name: "XSS Client",
        redirect_uris: ["javascript:alert(1)"]
      )
    }
    assert_raises(Oauth::CimdResolver::ResolutionError) { Oauth::CimdResolver.resolve_application!(url) }

    # Non-loopback http:// redirect_uri
    Oauth::CimdResolver.test_fetcher = ->(_u) {
      JSON.generate(
        client_id: url,
        client_name: "Plain HTTP Client",
        redirect_uris: ["http://attacker.example.test/callback"]
      )
    }
    assert_raises(Oauth::CimdResolver::ResolutionError) { Oauth::CimdResolver.resolve_application!(url) }

    # Non-public token_endpoint_auth_method
    Oauth::CimdResolver.test_fetcher = ->(_u) {
      JSON.generate(
        client_id: url,
        client_name: "Confidential Pretender",
        token_endpoint_auth_method: "client_secret_basic",
        redirect_uris: ["http://127.0.0.1:8888/callback"]
      )
    }
    assert_raises(Oauth::CimdResolver::ResolutionError) { Oauth::CimdResolver.resolve_application!(url) }

    # Oversize (> 32 KiB) response
    Oauth::CimdResolver.test_fetcher = ->(_u) { "x" * (33 * 1024) }
    assert_raises(Oauth::CimdResolver::ResolutionError) { Oauth::CimdResolver.resolve_application!(url) }
  end

  test "resolves and caches valid public CIMD application" do
    url = "https://desktop-agent.example.test/oauth/client-metadata.json"
    fetch_calls = 0
    Oauth::CimdResolver.test_dns_resolver = ->(_host) { ["93.184.216.34"] }
    Oauth::CimdResolver.test_fetcher = ->(_u) {
      fetch_calls += 1
      JSON.generate(
        client_id: url,
        client_name: "Desktop Agent",
        token_endpoint_auth_method: "none",
        redirect_uris: [
          "http://127.0.0.1:43123/oauth/callback",
          "https://desktop-agent.example.test/oauth/callback"
        ]
      )
    }

    app = Oauth::CimdResolver.resolve_application!(url)
    assert_equal 1, fetch_calls
    assert_equal url, app.uid
    assert_equal "Desktop Agent", app.name
    assert_equal false, app.confidential
    assert_nil app.secret
    assert_equal "cimd", app.registration_source
    assert_includes app.redirect_uri.split, "http://127.0.0.1:43123/oauth/callback"

    # Second call within TTL uses cached DB record without re-fetching
    cached = Oauth::CimdResolver.resolve_application!(url)
    assert_equal app.id, cached.id
    assert_equal 1, fetch_calls
  end
end
