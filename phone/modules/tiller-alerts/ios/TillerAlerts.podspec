Pod::Spec.new do |s|
  s.name = 'TillerAlerts'
  s.version = '0.0.1'
  s.summary = 'The answer to an alert of tiller, with the app closed'
  s.homepage = 'https://github.com/jrnxf/tiller'
  s.license = 'MIT'
  s.author = 'tiller'
  s.source = { git: '' }
  s.platforms = { :ios => '18.0' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoNotifications'
  s.dependency 'TillerVault'
  s.source_files = '*.swift'
end
