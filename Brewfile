# Fail fast if a formula or cask is declared in more than one Brewfile. The topic
# Brewfiles are eval'd through these same overrides (see the glob below), so this
# spans every Brewfile. brew bundle installs in parallel, so duplicates race on
# the Homebrew lock and abort bootstrap with a cryptic error.
def assert_unique_package(type, name)
  @declared_packages ||= {}
  key = [type, name]
  if @declared_packages[key]
    raise "Duplicate #{type} '#{name}' declared in more than one Brewfile. " \
          'Declare each package in exactly one topic Brewfile.'
  end
  @declared_packages[key] = true
end

# In CI, avoid installing Casks and Mac App Store apps which are slow and depended upon by dotfiles,
# and skip service management since runners lack a user launchd/systemd session.
# `ci: :extra` marks a formula nothing here configures or runs. CI's fast path
# sets HOMEBREW_DOTFILES_CORE_ONLY to skip those, and a nightly run installs them.
if ENV['CI']
  def cask(*args)
    assert_unique_package('cask', args.first)
  end
  def mas(*args) end

  def brew(name, options = {})
    assert_unique_package('brew', name)
    return if options[:ci] == :extra && ENV['HOMEBREW_DOTFILES_CORE_ONLY']

    super(name, options.except(:restart_service, :start_service, :ci))
  end
else
  def brew(name, options = {})
    assert_unique_package('brew', name)
    super(name, options.except(:ci))
  end

  def cask(name, *args)
    assert_unique_package('cask', name)
    super
  end

  def mas(*args) end unless $stdin.tty?
end

# A managed machine, the same test scripts/brew-managed-machine makes. Keep the
# two in step.
managed_preferences = '/Library/Managed Preferences'
screen_time_only = lambda do |dir|
  File.directory?(dir) && Dir.children(dir).all? { |f| f == 'complete.plist' || f.start_with?('com.apple.familycontrols.') }
end
corporate = Dir.exist?(managed_preferences) &&
            Dir.children(managed_preferences).any? { |entry| !screen_time_only.call(File.join(managed_preferences, entry)) }

cask_args appdir: '/Applications'

tap 'schpet/tap', trusted: true
tap 'teamookla/speedtest', trusted: true

brew 'cloc', ci: :extra
brew 'jnv', ci: :extra
brew 'openssl'
brew 'schpet/tap/linear'
brew 'teamookla/speedtest/speedtest', ci: :extra
brew 'watch'

cask '1password'
cask '1password-cli'
cask 'adobe-creative-cloud' unless corporate
cask 'backblaze' unless corporate
cask 'charles'
cask 'disk-drill'
cask 'dash'
cask 'figma'
cask 'geekbench'
cask 'ghostty@tip'
cask 'google-chrome'
cask 'hazel'
cask 'jordanbaird-ice'
cask 'istat-menus'
cask 'linearmouse'
cask 'lm-studio' unless corporate
cask 'lm-studio-bionic' unless corporate
cask 'monitorcontrol'
cask 'monodraw'
cask 'raycast'
cask 'slack'
cask 'the-unarchiver'
cask 'zoom'

mas '1Password for Safari', id: 1569813296
mas 'Actions', id: 1586435171
mas 'Amphetamine', id: 937984704
mas 'Parcel', id: 639968404
mas 'Fantastical', id: 975937182
mas 'Gifski', id: 1351639930
mas 'HazeOver', id: 430798174
mas 'iA Writer', id: 775737590
mas 'iFlicks', id: 408937559 unless corporate
mas 'Magnet', id: 441258766
mas 'Paprika', id: 1303222628 unless corporate
mas 'Pixelmator Pro', id: 1289583905
mas 'Speedtest', id: 1153157709
mas 'Streaks', id: 963034692
mas 'Xcode', id: 497799835

# Weather
mas 'Paku', id: 1534130193
# mas 'CARROT Weather: Alerts & Radar', id: 961390574 # https://github.com/mas-cli/mas/issues/321

# Recursively load Brewfiles relative to this file
# https://github.com/Homebrew/homebrew-bundle/issues/521#issuecomment-513551124
Dir.glob(File.join(File.dirname(__FILE__), '*', '**', 'Brewfile')) do |brewfile|
  eval(IO.read(brewfile), binding)
end

local_brewfile = File.expand_path('~/Brewfile.local')
eval(IO.read(local_brewfile), binding) if File.exist?(local_brewfile)
