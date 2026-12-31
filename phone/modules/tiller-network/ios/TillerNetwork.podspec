Pod::Spec.new do |s|
  s.name = 'TillerNetwork'
  s.version = '0.0.1'
  s.summary = 'No answer of a machine on the disk of the phone'
  s.homepage = 'https://github.com/jrnxf/tiller'
  s.license = 'MIT'
  s.author = 'tiller'
  s.source = { git: '' }
  s.platforms = { :ios => '18.0' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
